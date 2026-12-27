// PANT-3654: a phone caller who got nobody and left no word shows in Calls as a missed call. A caller who hung up
// before a word is marked as the call is written; a busy answer and a call the phone company lists that Cardea
// never saw are written as calls of their own, the second once however often it is read.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCallRecordsAccess, recordMissedCall } from '../../src/calls/sqlite-store.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';
import { sharedMemoryRig } from '../channels/shared-memory/rig.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function fixtureStore(): Promise<ReceptionistStore> {
  const dir = await mkdtemp(join(tmpdir(), 'cardea-missed-calls-'));
  dirs.push(dir);
  const raw = await openStore(join(dir, 'receptionist.db'));
  await migrate(raw, RECEPTIONIST_MIGRATIONS);
  return { ...raw, receptionistId: '00000000-0000-4000-8000-000000000001', slug: 'front' as Slug };
}

const CONTACT = 'ct_aaaaaaaaaaaaaaaaaaaaaaaa';

describe('missed calls in Calls (PANT-3654)', () => {
  it('marks a phone caller who hung up before a word, and not one who talked', async () => {
    const r = await sharedMemoryRig();
    const silent = await r.call();
    await silent.hangUp();
    const talked = await r.call();
    await talked.say('Hello, is anyone there?');
    await talked.hangUp();

    const missed = async (id: string) =>
      (await r.read((db) => db.get<{ missed: string | null }>('select missed from calls where id = ?', [id])))?.missed;
    expect(await missed(silent.sessionId)).toBe('silent');
    expect(await missed(talked.sessionId)).toBeNull();
    expect(r.errors).toEqual([]);
  });

  it('shows a busy answer as missed', async () => {
    const store = await fixtureStore();
    const at = '2026-03-04T09:00:00.000Z';
    expect(
      await recordMissedCall(store, {
        callId: 'call-busy',
        contactId: CONTACT,
        kind: 'busy',
        startedAt: at,
        endedAt: at,
        channelId: 'channel.phone-plivo',
      }),
    ).toBe(true);
    const [call] = await createCallRecordsAccess(store).listCalls({ limit: 10 });
    expect(call).toMatchObject({
      id: 'call-busy',
      missed: 'busy',
      outcome: { kind: 'ended', why: 'missed' },
      startedAt: at,
      recordingState: 'off',
    });
  });

  it('shows a call the phone company lists that Cardea never saw as missed with its time, once', async () => {
    const store = await fixtureStore();
    const unseen = {
      callId: 'call-unseen',
      contactId: CONTACT,
      kind: 'unseen' as const,
      startedAt: '2026-03-04T08:00:00.000Z',
      endedAt: '2026-03-04T08:00:30.000Z',
      channelId: 'channel.phone-plivo',
      carrierCallId: 'carrier-call-1',
    };
    expect(await recordMissedCall(store, unseen)).toBe(true);
    // Read again when Cardea is back a second time: the same call, under any id of ours, is not stored twice.
    expect(await recordMissedCall(store, { ...unseen, callId: 'call-unseen-again' })).toBe(false);
    const calls = await createCallRecordsAccess(store).listCalls({ limit: 10 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ missed: 'unseen', startedAt: '2026-03-04T08:00:00.000Z' });
  });
});
