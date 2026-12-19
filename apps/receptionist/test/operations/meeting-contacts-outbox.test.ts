// PANT-2884 over a real install: a meeting's contact review offers every person it found to the
// contacts outbox, where they wait for the operator (D41).
//   - the fixture meeting (three people, one introduction) holds three proposals and one intro, and
//     nothing reaches the contact book;
//   - everything taken from chat or speech sits in `untrusted`;
//   - a second extraction holds nobody twice; rejecting drops a person, editing revises them;
//   - with no contact book chosen nothing is held.
// Placeholder names and example domains only.
import { describe, expect, it } from 'vitest';
import type { ContactProposal } from '../../src/contracts/contacts-sink.js';
import { meetingContacts } from '../../src/core/meeting-contacts.js';
import { createMeetingChatStore } from '../../src/meetings/chat/store.js';
import { chatDedupeKey } from '../../src/meetings/chat/types.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { CHAT, TURNS } from '../contacts-outbox/meeting-fixture.js';
import { hold, occurrence } from '../meetings/store-rig.js';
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
});
