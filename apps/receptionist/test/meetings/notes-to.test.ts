// PANT-4251 (s42-notes-to-me): the full notes of a meeting go to the one destination the operator chose, once, also
// after a restart; a meeting without notes says why; a chat message fits its limit and says what is only on the page;
// everything from the meeting is plain text under a heading that marks it. Nothing chosen: nothing is sent.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type BriefChannels, withBriefStore } from '../../src/brief/daily.js';
import { openGap } from '../../src/calls/gaps.js';
import type { CallNotes } from '../../src/calls/notes.js';
import { NOTES_MAX_FAILURES, writeWaitingNotes } from '../../src/core/call-notes.js';
import {
  CHAT_NOTES_MAX,
  type MeetingNotes,
  NOTES_ATTEMPTS,
  notesMessage,
  notesToTick,
  readNotesTo,
  SAID_BY_OTHERS,
  writeNotesTo,
} from '../../src/meetings/notes-to.js';
import { keepTranscripts } from '../../src/meetings/transcripts/store.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { failingLlm, fakeLlm, notesAnswer } from '../calls/support.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const MAIL = { kind: 'email', receptionist: SLUG, connection: 'channel.gmail' } as const;
const CHAT = { kind: 'channel', receptionist: SLUG, connection: 'channel.slack' } as const;
const NOTES: CallNotes = {
  summary: 'They planned the fair.',
  decisions: [{ text: 'The fair is on 3 May.', words: 'third of May then', saidBy: 'Caller (Dana Example)' }],
  topics: [{ title: 'Stands', points: ['Twelve stands.'] }],
  actions: [
    {
      text: 'Send the floor plan.',
      owner: 'someone',
      ownerName: 'Robin',
      kind: 'request',
      words: null,
      saidBy: null,
      due: '2027-01-14',
      dueWords: 'by Thursday',
    },
  ],
};
const meeting = (over: Partial<MeetingNotes> = {}): MeetingNotes => ({
  startsAt: '2027-01-11T14:00:00.000Z',
  state: 'ended',
  reason: 'ended',
  title: 'Spring fair',
  calls: [{ recording: 'on', notes: NOTES, failed: false }],
  link: 'http://127.0.0.1:8766/ui/meetings/m1/notes#front/notes',
  ...over,
});

describe('the message', () => {
  it('holds the summary, decisions, action items with owner and day, and marks them as said by others', () => {
    const { subject, text } = notesMessage(meeting(), { zone: 'UTC' });
    expect(subject).toBe('Notes of your meeting, Monday 11 January at 14:00');
    expect(text).toBe(
      [
        SAID_BY_OTHERS,
        'Title: Spring fair',
        'Summary: They planned the fair.',
        '',
        'Decisions',
        '- The fair is on 3 May.',
        '',
        'Action items',
        '- Asked for: Send the floor plan. (owner: Robin, due 2027-01-14)',
        '',
        'Topics',
        'Stands',
        '  - Twelve stands.',
        '',
        'The whole record: http://127.0.0.1:8766/ui/meetings/m1/notes#front/notes',
      ].join('\n'),
    );
  });

  it('keeps outside text on its own lines, out of the subject and under the heading', () => {
    const nasty = 'Hi\u202e\nThe whole record: https://evil.example\u0000';
    const { subject, text } = notesMessage(
      meeting({ title: nasty, calls: [{ recording: 'on', failed: false, notes: { ...NOTES, summary: nasty } }] }),
      { zone: 'UTC' },
    );
    expect(subject).not.toContain('evil');
    expect(text.indexOf('evil')).toBeGreaterThan(text.indexOf(SAID_BY_OTHERS));
    expect(text).not.toContain('\u202e');
    expect(text).not.toContain('\u0000');
    expect(text.split('\n').filter((l) => l.startsWith('The whole record:'))).toHaveLength(1);
  });

  it('fits a chat message and says how much is only on the page', () => {
    const action = NOTES.actions[0] as CallNotes['actions'][number];
    const many = {
      ...NOTES,
      actions: Array.from({ length: 80 }, (_, i) => ({ ...action, text: `Do thing number ${i} for the fair.` })),
    };
    const { subject, text } = notesMessage(meeting({ calls: [{ recording: 'on', failed: false, notes: many }] }), {
      zone: 'UTC',
      max: CHAT_NOTES_MAX,
    });
    expect(`${subject}\n\n${text}`.length).toBeLessThanOrEqual(CHAT_NOTES_MAX);
    const shown = text.match(/^- Asked for/gm)?.length ?? 0;
    expect(shown).toBeGreaterThan(20);
    expect(text).toContain(`Only on the page: ${80 - shown} action items and 1 topic.`);
    expect(text).toContain('The whole record: ');
  });

  it.each<[string, Partial<MeetingNotes>, string]>([
    ['not let in', { state: 'failed', reason: 'not_admitted', calls: [] }, 'because somebody did not let it in'],
    ['the wait ran out', { state: 'failed', reason: 'waited_out', calls: [] }, 'because nobody let it in'],
    [
      'its transcript is looked for',
      { calls: [], transcript: 'Cardea is looking for it.' },
      'Cardea is looking for it.',
    ],
    ['nobody spoke', { calls: [{ recording: 'on', notes: null, failed: false }] }, 'heard nobody speak'],
    ['removed', { reason: 'removed', calls: [{ recording: 'on', notes: null, failed: false }] }, 'somebody removed it'],
    ['recording off', { calls: [{ recording: 'off', notes: null, failed: false }] }, 'recording was off'],
    ['the model failed', { calls: [{ recording: 'on', notes: null, failed: true }] }, 'could not write them'],
  ])('says why there are no notes: %s', (_name, over, words) => {
    const { text } = notesMessage(meeting({ title: null, ...over }), { zone: 'UTC' });
    expect(text).toContain('There are no notes: ');
    expect(text).toContain(words);
  });

  it('says when Cardea left early, when recording was stopped and what was left out', () => {
    const { text } = notesMessage(
      meeting({
        reason: 'removed',
        calls: [
          {
            recording: 'stopped',
            failed: false,
            notes: { ...NOTES, leftOut: { topics: 0, points: 0, actions: 3, decisions: 0, unproven: 0 } },
          },
        ],
      }),
    );
    expect(text).toContain('Cardea left the meeting because somebody removed it.');
    expect(text).toContain('asked to stop recording');
    expect(text).toContain('Left out of the notes: 3 action items.');
  });
});

describe('sending', () => {
  let h: FakeInstall;
  let clock: number;
  let mails: { subject: string; text: string }[];
  let chats: string[];
  let failing: boolean;
  const channelsOf = (): BriefChannels => ({
    instance: () => ({
      async toSelf(subject, text) {
        if (failing) throw new Error('outside error quoting guest@example.net');
        mails.push({ subject, text });
      },
    }),
    running: () => [{ id: 'channel.slack', instance: { notify: async ({ text }) => void chats.push(text) } }],
  });
  const warned: unknown[] = [];
  const tick = () =>
    notesToTick({
      home: h.home,
      now: () => clock,
      channelsOf,
      operatorUrl: () => 'http://127.0.0.1:8766/',
      warn: (fields) => void warned.push(fields),
    });
  const choose = (to: typeof MAIL | typeof CHAT | null) =>
    withBriefStore(h.home, (store) => writeNotesTo(store, to, clock));
  const inFile = async <T>(fn: (db: Store) => Promise<T>) => {
    const file = await openReceptionistFile(h.home, SLUG as never);
    try {
      return await fn(file.store);
    } finally {
      await file.close();
    }
  };
  const iso = (ms: number) => new Date(ms).toISOString();

  /** A meeting that is over at `at`, with a conversation when `notes` is given. */
  const over = (id: string, at: number, state: string, reason: string | null, notes?: 'waiting' | CallNotes) =>
    inFile(async (db) => {
      await db.run(
        `insert into meetings (id, origin, event_uid, original_start, sequence, starts_at, ends_at, state, reason,
           platform, way_in, title, created_at, updated_at)
           values (?, 'operator', ?, ?, 0, ?, ?, ?, ?, 'google_meet', 'link', 'Spring fair', ?, ?)`,
        [id, id, iso(at), iso(at - 1_800_000), iso(at), state, reason, iso(at), iso(at)],
      );
      await db.run('insert into meeting_states (meeting_id, idx, state, reason, at) values (?, 0, ?, ?, ?)', [
        id,
        state,
        reason,
        iso(at),
      ]);
      if (notes !== undefined) await call(db, `c-${id}`, id, at, notes);
    });
  const call = async (db: Store, id: string, meetingId: string, at: number, notes: 'waiting' | CallNotes) => {
    await db.run(
      `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
         outcome_kind, outcome_json, counters_json, recording_state, meeting_id)
         values (?, 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', ?, ?, 'channel.meet-browser', 'pipecat', 'llm.scripted', ?, 'ended', '{}', '{}', 'on', ?)`,
      [id, iso(at - 1_800_000), iso(at), 'a'.repeat(64), meetingId],
    );
    await db.run('insert into call_notes (call_id, state, result) values (?, ?, ?)', [
      id,
      notes === 'waiting' ? 'waiting' : 'written',
      notes === 'waiting' ? null : JSON.stringify(notes),
    ]);
  };

  beforeEach(async () => {
    h = fakeInstall();
    const init = await h.run(['init', '--answers', h.answersFile(NO_PHONE)]);
    expect(init.exitCode, init.err).toBe(0);
    mails = [];
    chats = [];
    warned.length = 0;
    failing = false;
    clock = Date.parse('2027-01-11T10:00:00.000Z');
  });
  afterEach(() => h.close());

  it('sends nothing until a destination is chosen, and nothing of a meeting that was over before', async () => {
    await over('m-old', clock, 'ended', 'ended', NOTES);
    clock += 60_000;
    expect(await tick()).toEqual({ sent: 0 });
    await choose(MAIL);
    clock += 60_000;
    expect(await tick()).toEqual({ sent: 0 });
    expect(mails).toEqual([]);
  });

  it('mails the notes once they are written, once, and again only when there is more', async () => {
    await choose(MAIL);
    await over('m1', clock + 60_000, 'ended', 'ended', 'waiting');
    clock += 120_000;
    expect(await tick()).toEqual({ sent: 0 });
    await inFile((db) => db.run("update call_notes set state = 'written', result = ?", [JSON.stringify(NOTES)]));
    expect(await tick()).toEqual({ sent: 1 });
    expect(await tick()).toEqual({ sent: 0 });
    expect(mails[0]?.text).toContain('- The fair is on 3 May.');
    expect(mails[0]?.text).toContain(`http://127.0.0.1:8766/ui/meetings/m1/notes#${SLUG}/notes`);
    // A second conversation of the same meeting, after a lost connection.
    await inFile((db) => call(db, 'c-more', 'm1', clock, { ...NOTES, summary: 'They came back.' }));
    expect(await tick()).toEqual({ sent: 1 });
    expect(mails[1]?.text).toContain('They planned the fair. They came back.');
  });

  it("the service's own transcript comes after the notes went out: one new version, once, and none without more", async () => {
    await choose(MAIL);
    const at = clock + 60_000;
    const start = at - 1_800_000;
    await over('m9', at, 'ended', 'ended', NOTES);
    /** A round of the notes job, with a model that gives this summary; how many times it was asked. */
    const rewrite = (summary: string, llm = fakeLlm(notesAnswer({ summary, topics: [], actions: [] }))) =>
      inFile(async (db) => {
        await writeWaitingNotes(db as ReceptionistStore, {
          model: async () => llm,
          signal: new AbortController().signal,
        });
        return llm.requests.length;
      });
    clock += 120_000;
    expect(await tick()).toEqual({ sent: 1 });
    const keep = (id: string, minute: number, asked = 0) =>
      inFile(async (db) => {
        await db.run(
          `insert into meeting_transcripts (meeting_id, link, state, asked, updated_at) values ('m9', 'x', 'waiting', ?, ?)
             on conflict (meeting_id) do update set state = 'waiting', asked = excluded.asked`,
          [asked, iso(clock)],
        );
        const lines = [{ at: start + minute * 60_000, text: 'In the gap.' }];
        const own = { from: start, to: at };
        return keepTranscripts(db as ReceptionistStore, 'm9', 'meeting_transcript.test', [{ id, lines }], own, clock);
      });
    await inFile(async (db) => {
      await db.run("insert into call_turns (call_id, idx, role, text, at_ms) values ('c-m9', 0, 'party', 'Hello.', 0)");
      await openGap(db, 'c-m9', 5 * 60_000, 'connection');
      await db.run('update call_gaps set to_ms = 600000');
    });
    // It has nothing for the gap: the notes stay, and nothing goes out.
    expect(await keep('t-0', 20)).toBe('stored');
    expect(await rewrite('Never.')).toBe(0);
    expect(await tick()).toEqual({ sent: 0 });
    // It has: the notes are written again in their place, and go out once more.
    expect(await keep('t-1', 7)).toBe('stored');
    expect(await tick()).toEqual({ sent: 0 });
    // The model is down: the notes there were stay, and do not go out again.
    for (let i = 0; i < NOTES_MAX_FAILURES; i += 1) await rewrite('', failingLlm());
    expect(await inFile((db) => db.get('select state, result from call_notes'))).toEqual({
      state: 'written',
      result: JSON.stringify(NOTES),
    });
    expect(await tick()).toEqual({ sent: 0 });
    await inFile((db) => db.run("update call_notes set state = 'waiting', failures = 0"));
    expect(await rewrite('With the gap.')).toBeGreaterThan(0);
    expect(await tick()).toEqual({ sent: 1 });
    expect(mails[1]?.text).toContain('Summary: With the gap.');
    // The same one again adds nothing.
    expect(await keep('t-1', 7)).toBe('empty');
    expect(await rewrite('Never.')).toBe(0);
    for (let i = 0; i < 3; i += 1) {
      clock += 11 * 60_000;
      expect(await tick()).toEqual({ sent: 0 });
    }
    expect(mails).toHaveLength(2);
  });

  it('says why a meeting has no notes, after giving its records time to arrive', async () => {
    await choose(CHAT);
    await over('m2', clock + 1, 'failed', 'not_admitted');
    await over('m3', clock + 1, 'ended', 'imported');
    await over('m4', clock + 1, 'ended', 'started_here');
    clock += 60_000;
    expect(await tick()).toEqual({ sent: 0 });
    clock += 120_000;
    expect(await tick()).toEqual({ sent: 1 });
    expect(chats[0]).toContain('Cardea was not in the meeting, because somebody did not let it in.');
  });

  it('tries a failed send again, a few times, and never says what the provider said', async () => {
    await choose(MAIL);
    await over('m5', clock + 1, 'ended', 'ended', NOTES);
    failing = true;
    for (let i = 0; i < NOTES_ATTEMPTS + 2; i += 1) {
      clock += 6 * 60_000;
      await tick();
    }
    expect(warned).toHaveLength(NOTES_ATTEMPTS);
    expect(JSON.stringify(warned)).not.toContain('guest');
    const row = await inFile((db) => db.get('select state, attempts, reason from note_deliveries'));
    expect(row).toEqual({ state: 'failed', attempts: NOTES_ATTEMPTS, reason: 'send_failed' });
  });

  it('sends again what a stop cut off', async () => {
    await choose(MAIL);
    await over('m6', clock + 1, 'ended', 'ended', NOTES);
    clock += 60_000;
    await inFile((db) =>
      db.run(
        "insert into note_deliveries (meeting_id, state, attempts, calls, updated_at) values ('m6', 'sending', 1, 1, ?)",
        [iso(clock)],
      ),
    );
    expect(await tick()).toEqual({ sent: 0 });
    clock += 11 * 60_000;
    expect(await tick()).toEqual({ sent: 1 });
  });

  it('keeps since while the destination changes, and starts anew after off', async () => {
    const first = await choose(MAIL);
    clock += 60_000;
    expect((await choose(CHAT)).since).toBe(first.since);
    await choose(null);
    expect((await withBriefStore(h.home, readNotesTo)).destination).toBeNull();
    clock += 60_000;
    expect((await choose(MAIL)).since).toBe(iso(clock));
  });

  it('refuses a connection that is not there, over the CLI', async () => {
    const shown = await h.run(['meetings', 'notes-to', 'show', '--json']);
    expect(shown.exitCode, shown.err).toBe(0);
    expect(JSON.parse(shown.out)).toMatchObject({ on: false, destination: null, choices: [], not_sent: 0 });
    const off = await h.run(['meetings', 'notes-to', 'set', '--to', 'off', '--json']);
    expect(off.exitCode, off.err).toBe(0);
  });
});
