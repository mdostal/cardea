// s24-own-notes, S24.23: the operator's own notes stay on the call record after the call, next to the notes by
// topic, and follow the transcript: when retention ends the transcript the notes go with it, and erasing the person
// of the call erases them too. Real install, real operations; invented meetings, people and notes only.
import { createInMemoryStorage, createTestMemory } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { deletePerson } from '../../src/data-handling/person.js';
import { sweep } from '../../src/data-handling/retention.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import { type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';

const CONTACT = 'ct_aaaaaaaaaaaaaaaaaaaaaaaa';
const NOTE = 'the budget is twelve thousand for the pilot';
const DAY = 86_400_000;

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A meeting held and over: its call recorded with a transcript, and one own note on it. */
async function heldCall() {
  h = await meetingsHome();
  const home = h;
  const id = await home.hold({ title: 'Pilot planning' });
  const ended = new Date().toISOString();
  await home.withStore((_meetings, store) =>
    recordCall(store, {
      callId: 'call-1',
      contactId: CONTACT,
      outcome: { kind: 'ended', why: 'completed' },
      endedAt: ended,
      facts: {
        startedAt: ended,
        channelId: 'channel.console',
        runtimeId: 'text',
        modelId: 'llm.scripted',
        rulesHash: 'a'.repeat(64),
        counters: { turns: 2 },
        recordingState: 'on',
        turns: [
          { idx: 0, role: 'assistant', text: 'Hello, this is the receptionist.' },
          { idx: 1, role: 'party', text: 'We would like to plan the pilot.' },
        ],
        meeting: { id, leaveReason: 'outcome' },
      },
    }),
  );
  const added = await home.api('screen.note.add', { slug: SLUG, id, text: NOTE });
  expect(added.status).toBe(200);
  const record = () => home.api('calls.notes', { slug: SLUG, id: 'call-1' });
  const kept = () =>
    home.withStore((_meetings, store) => store.all<{ id: string }>('select id from screen_notes order by rowid'));
  const meetingKept = () =>
    home.withStore(
      async (_meetings, store) => (await store.get('select 1 from meetings where id = ?', [id])) !== undefined,
    );
  return { h: home, id, record, kept, meetingKept };
}

const scopeOf = (store: ReceptionistStore, now: Date) => ({
  db: store,
  receptionistId: store.receptionistId,
  dir: '.',
  adapterId: 'memory.local',
  memory: createTestMemory(createInMemoryStorage().forAdapter('memory.local')),
  ownGraph: false,
  salt: 'salt',
  erasers: () => undefined,
  now: () => now,
});

const periods = (transcripts: number | null) => ({
  transcripts_days: transcripts,
  contacts_days: null,
  recordings_days: null,
});

describe('own notes follow the transcript (S24.23)', () => {
  it('stay on the call record after the call, beside the notes by topic', async () => {
    const t = await heldCall();
    const shown = await t.record();
    expect(shown.status).toBe(200);
    expect(shown.body.data.own_notes).toEqual([expect.objectContaining({ pinned: false, edited_at: null })]);
    expect(JSON.stringify(shown.body.data)).not.toContain('twelve');
    expect(shown.body.untrusted['own_notes[0].text']).toMatchObject({ text: NOTE, source: 'operator' });
  });

  it('are kept while the transcript is, and are gone with it after retention ends', async () => {
    const t = await heldCall();
    const later = new Date(Date.now() + 60 * DAY);
    // Meetings are kept for years here, so only the transcript period can take the notes.
    await t.h.withStore((_m, store) =>
      sweep(scopeOf(store, later), periods(90), 3650, { dryRun: false }, { actor: 'operator', via: 'cli' }),
    );
    expect(await t.kept()).toHaveLength(1);

    await t.h.withStore((_m, store) =>
      sweep(scopeOf(store, later), periods(30), 3650, { dryRun: true }, { actor: 'operator', via: 'cli' }),
    );
    expect(await t.kept()).toHaveLength(1);

    await t.h.withStore((_m, store) =>
      sweep(scopeOf(store, later), periods(30), 3650, { dryRun: false }, { actor: 'operator', via: 'cli' }),
    );
    expect(await t.kept()).toEqual([]);
    expect(await t.meetingKept()).toBe(true);
    const shown = await t.record();
    expect(shown.body.data.own_notes).toBeUndefined();
    expect(JSON.stringify(shown.body)).not.toContain('twelve');
  });

  it('are kept when no transcript period is set', async () => {
    const t = await heldCall();
    const later = new Date(Date.now() + 3000 * DAY);
    await t.h.withStore((_m, store) =>
      sweep(scopeOf(store, later), periods(null), 36500, { dryRun: false }, { actor: 'operator', via: 'cli' }),
    );
    expect(await t.kept()).toHaveLength(1);
  });

  it('are erased with the person of the call', async () => {
    const t = await heldCall();
    await t.h.withStore((_m, store) =>
      store.transaction((tx) =>
        deletePerson(
          tx,
          'salt-for-the-test',
          { contactIds: [CONTACT], nodeIds: [], localNodeIds: [], organisers: [] },
          async () => undefined,
        ),
      ),
    );
    expect(await t.kept()).toEqual([]);
  });
});
