// PANT-2884 over a real install: a meeting's contact review offers every person it found to the
// contacts outbox, where they wait for the operator (D41).
//   - the fixture meeting (three people, one introduction) holds three proposals and one intro, and
//     nothing reaches the contact book;
//   - everything taken from chat or speech sits in `untrusted`;
//   - a second extraction holds nobody twice; rejecting drops a person, editing revises them;
//   - with no contact book chosen nothing is held;
//   - a person's proposal goes when their review row goes: with the transcript turns it came from, with
//     the meeting in the retention sweep, and with the meeting in an organiser erase, sent or not;
//   - erasing a person by email removes their review row, the lines it came from and their proposal,
//     sent or not, while the meeting stays, and a later extraction does not propose them again (PANT-3069).
// Placeholder names and example domains only.
import { describe, expect, it } from 'vitest';
import { forgetGoneMeetingPeople } from '../../src/contacts-outbox/meeting-forget.js';
import type { ContactProposal } from '../../src/contracts/contacts-sink.js';
import { openDataHandling } from '../../src/core/data-handling.js';
import { meetingContacts } from '../../src/core/meeting-contacts.js';
import { createMeetingChatStore } from '../../src/meetings/chat/store.js';
import { chatDedupeKey } from '../../src/meetings/chat/types.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { CHAT, TURNS } from '../contacts-outbox/meeting-fixture.js';
import { hold, occurrence, TRUSTED } from '../meetings/store-rig.js';
import { CLI } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';
import { sinkHome } from '../support/contacts-sink-home.js';

const STUDIO = slug('studio');
type Home = Awaited<ReturnType<typeof sinkHome>>;

async function withFile<T>(h: Home, run: (file: Awaited<ReturnType<typeof openReceptionistFile>>) => Promise<T>) {
  const file = await openReceptionistFile(h.home, STUDIO);
  try {
    return await run(file);
  } finally {
    await file.close();
  }
}

/** A held meeting with the fixture's chat and its labelled turns. */
async function fixtureMeeting(h: Home): Promise<string> {
  return withFile(h, async ({ store }) => {
    const meeting = await createMeetingStore(store).put(occurrence(), hold);
    const at = '2027-03-02T12:31:00.000Z';
    await createMeetingChatStore(store).add(
      meeting.id,
      CHAT.map(({ author, text }) => ({
        meetingId: meeting.id,
        author,
        at,
        text,
        source: 'import' as const,
        dedupeKey: chatDedupeKey({ author, at, text }),
      })),
    );
    await store.run(
      "insert into calls(id,contact_id,started_at,ended_at,channel_id,runtime_id,model_id,rules_hash,outcome_kind,outcome_json,counters_json,recording_state,meeting_id) values('call-1','key','start','end','fake','fake','fake','hash','ended','{}','{}','on',?)",
      [meeting.id],
    );
    for (const [i, turn] of TURNS.entries())
      await store.run("insert into call_turns(call_id,idx,role,text,speaker) values('call-1',?,'party',?,?)", [
        i + 1,
        turn.text,
        turn.author,
      ]);
    return meeting.id;
  });
}

const outbox = (h: Home) =>
  withFile(h, async ({ store }) => {
    const rows = await (store.installMemory?.all<{ state: string; source_kind: string; proposal_json: string }>(
      'select state, source_kind, proposal_json from contacts_outbox order by created_at, rowid',
    ) ?? Promise.resolve([]));
    return rows.map((row) => ({ ...row, proposal: JSON.parse(row.proposal_json) as ContactProposal }));
  });

/** Marks the first held proposal sent, as a send to the contact book would. */
const sendOne = (h: Home) =>
  withFile(h, async ({ store }) => {
    await store.installMemory?.run(
      "update contacts_outbox set state = 'sent', sent_at = updated_at where rowid = (select min(rowid) from contacts_outbox)",
    );
  });

/** Data handling over the home, a long time after the fixture meeting. */
const dataHandling = (h: Home) =>
  openDataHandling(
    {
      open: h.mechanism.open,
      registry: h.mechanism.registry,
      erasers: () => undefined,
      now: () => new Date('2031-01-01T00:00:00.000Z'),
    },
    h.home,
    STUDIO,
  );

const review = (h: Home, id: string) => meetingContacts(h.mechanism).list(h.home, STUDIO, id, 0);

describe('a meeting review and the contacts outbox (PANT-2884)', () => {
  it('holds three proposals and one introduction, and nothing leaves before approval', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    const contacts = meetingContacts(h.mechanism);
    expect((await contacts.extract(h.home, STUDIO, id, CLI)).added).toBe(3);

    const held = await outbox(h);
    expect(held.map((row) => [row.state, row.source_kind])).toEqual([
      ['waiting', 'meeting'],
      ['waiting', 'meeting'],
      ['waiting', 'meeting'],
    ]);
    expect(await h.book.held?.()).toEqual([]);
    const proposals = held.map((row) => row.proposal);
    expect(proposals.map((p) => p.untrusted.name).sort()).toEqual([
      'Avery Example',
      'Bram Sample',
      'Celeste Placeholder',
    ]);
    for (const p of proposals) {
      expect(p.source).toMatchObject({ system: 'cardea', receptionist: 'studio', kind: 'meeting', ref: id });
      expect(p.untrusted.met).toEqual({ where: 'Zoom meeting "Example planning"' });
      expect(p.trusted).toEqual({});
    }
    const intros = proposals.filter((p) => p.untrusted.intro !== undefined);
    expect(intros).toHaveLength(1);
    expect(intros[0]?.untrusted).toMatchObject({
      name: 'Celeste Placeholder',
      emails: ['celeste@example.org'],
      intro: { introducedBy: 'Avery Example', to: 'Bram Sample' },
    });
    // What chat and speech gave sits in the untrusted half only.
    const outside = JSON.stringify(proposals.map(({ untrusted: _untrusted, ...rest }) => rest));
    expect(outside).not.toMatch(/Avery|Bram|Celeste|Mallory|example\.(com|org)|linkedin|SYSTEM/);
    expect(JSON.stringify(proposals)).not.toContain('Mallory');

    // A second extraction holds nobody twice.
    expect((await contacts.extract(h.home, STUDIO, id, CLI)).added).toBe(0);
    expect(await outbox(h)).toHaveLength(3);
  });

  it('rejecting a person drops what waits for them; editing one revises it', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    const contacts = meetingContacts(h.mechanism);
    await contacts.extract(h.home, STUDIO, id, CLI);
    const [avery, bram] = await review(h, id);
    const name = (row: typeof avery) => row?.fields.find((f) => f.field === 'name')?.value;
    expect([name(avery), name(bram)]).toEqual(['Avery Example', 'Bram Sample']);

    await contacts.decide(h.home, STUDIO, id, avery?.id ?? '', { action: 'reject' }, CLI);
    await contacts.decide(
      h.home,
      STUDIO,
      id,
      bram?.id ?? '',
      { action: 'edit', field: 'role', value: 'Designer' },
      CLI,
    );
    const byName = new Map((await outbox(h)).map((row) => [row.proposal.untrusted.name, row]));
    expect(byName.get('Avery Example')?.state).toBe('dropped');
    expect(byName.get('Bram Sample')).toMatchObject({
      state: 'waiting',
      proposal: { untrusted: { title: 'Designer' } },
    });
    expect(byName.get('Celeste Placeholder')?.state).toBe('waiting');

    // Approving a rejected person holds them again.
    await contacts.decide(h.home, STUDIO, id, avery?.id ?? '', { action: 'approve' }, CLI);
    expect((await outbox(h)).find((row) => row.proposal.untrusted.name === 'Avery Example')?.state).toBe('waiting');
    await contacts.decide(h.home, STUDIO, id, avery?.id ?? '', { action: 'reject' }, CLI);

    // Extracting again neither brings a rejected person back nor duplicates the edited one.
    await contacts.extract(h.home, STUDIO, id, CLI);
    const again = await outbox(h);
    expect(again).toHaveLength(3);
    expect(again.filter((row) => row.state === 'dropped')).toHaveLength(1);
    expect(await h.book.held?.()).toEqual([]);
  });

  it('with no contact book chosen holds nothing', async () => {
    const h = await sinkHome();
    const id = await fixtureMeeting(h);
    expect((await meetingContacts(h.mechanism).extract(h.home, STUDIO, id, CLI)).added).toBe(3);
    expect(await outbox(h)).toEqual([]);
  });

  it('a proposal goes with the transcript turns its person came from', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    await meetingContacts(h.mechanism).extract(h.home, STUDIO, id, CLI);
    await sendOne(h);
    await withFile(h, async ({ store }) => {
      // Celeste was only heard on the call: her review row goes with the turn (forget_meeting_contact).
      await store.run("delete from call_turns where call_id = 'call-1' and idx = 1");
      expect(await forgetGoneMeetingPeople(store, store.receptionistId, await ensureContactSalt(store))).toBe(1);
    });
    const left = await outbox(h);
    expect(left.map((row) => row.proposal.untrusted.name).sort()).toEqual(['Avery Example', 'Bram Sample']);
    expect(JSON.stringify(left)).not.toContain('celeste@example.org');
  });

  it('the retention sweep removes the proposals of a past meeting, sent ones too', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    await meetingContacts(h.mechanism).extract(h.home, STUDIO, id, CLI);
    await sendOne(h);
    expect((await outbox(h)).map((row) => row.state).sort()).toEqual(['sent', 'waiting', 'waiting']);
    const period = { slug: STUDIO, key: 'meetings.keep_days', value: '30' };
    expect((await h.service.setSetting(h.home, period, { ...CLI, confirmedVia: 'prompt' })).ok).toBe(true);
    const access = await dataHandling(h);
    try {
      expect((await access.retention({ dryRun: true }, CLI)).meetings.deleted).toBe(1);
      expect(await outbox(h)).toHaveLength(3);
      await access.retention({ dryRun: false }, CLI);
    } finally {
      await access.close();
    }
    expect(await outbox(h)).toEqual([]);
    await expect(review(h, id)).rejects.toThrow('No such meeting');
  });

  it('erasing the organiser removes the proposals of the meetings they organised', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    await meetingContacts(h.mechanism).extract(h.home, STUDIO, id, CLI);
    const access = await dataHandling(h);
    try {
      expect((await access.forget({ email: TRUSTED }, CLI)).erased.meetings).toBe(1);
    } finally {
      await access.close();
    }
    expect(await outbox(h)).toEqual([]);
  });

  it('erasing a person by email removes their proposal, and extracting again does not bring them back', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await fixtureMeeting(h);
    // Dana's address ends with Avery's: a different person, who stays.
    await withFile(h, async ({ store }) => {
      const at = '2027-03-02T12:32:00.000Z';
      const text = 'Hello, my email is dana.avery@example.com';
      await createMeetingChatStore(store).add(id, [
        {
          meetingId: id,
          author: 'Dana Other',
          at,
          text,
          source: 'import' as const,
          dedupeKey: chatDedupeKey({ author: 'Dana Other', at, text }),
        },
      ]);
    });
    const contacts = meetingContacts(h.mechanism);
    expect((await contacts.extract(h.home, STUDIO, id, CLI)).added).toBe(4);
    // Avery's proposal is the first held; it was sent before the erase.
    await sendOne(h);
    expect((await outbox(h)).find((row) => row.state === 'sent')?.proposal.untrusted.name).toBe('Avery Example');

    const access = await dataHandling(h);
    try {
      const counts = await access.count({ email: 'Avery@Example.com' });
      expect(counts).toMatchObject({ meetings: 0, messages: 1, turns: 1 });
      const result = await access.forget({ email: 'Avery@Example.com' }, CLI);
      expect(result.found).toBe(true);
      expect(result.erased).toMatchObject({ meetings: 0, messages: 1, turns: 1 });
    } finally {
      await access.close();
    }

    const names = async () => (await review(h, id)).map((row) => row.fields.find((f) => f.field === 'name')?.value);
    expect(await names()).not.toContain('Avery Example');
    expect((await outbox(h)).map((row) => row.proposal.untrusted.name)).not.toContain('Avery Example');
    await withFile(h, async ({ store }) => {
      const chat = await store.all<{ author: string }>('select author from meeting_chat where meeting_id = ?', [id]);
      expect(chat.map((row) => row.author)).not.toContain('Avery Example');
      expect(chat.map((row) => row.author)).toContain('Dana Other');
      const turns = await store.all<{ speaker: string }>("select speaker from call_turns where call_id = 'call-1'");
      expect(turns.map((row) => row.speaker)).toEqual(['Celeste Placeholder']);
    });

    // The meeting stays, and the next extraction finds nobody new.
    expect((await contacts.extract(h.home, STUDIO, id, CLI)).added).toBe(0);
    expect(await names()).not.toContain('Avery Example');
    const left = await outbox(h);
    expect(left.map((row) => row.proposal.untrusted.name).sort()).toEqual([
      'Bram Sample',
      'Celeste Placeholder',
      'Dana Other',
    ]);
    expect(await names()).toContain('Dana Other');
    expect(JSON.stringify(left)).not.toMatch(/Avery Example|"avery@example\.com"/);
    expect(JSON.stringify(left)).toContain('dana.avery@example.com');
  });
});
