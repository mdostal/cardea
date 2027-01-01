// PANT-4247: writing a running meeting's words never holds up the conversation, and a write that fails is tried again.
import { describe, expect, it } from 'vitest';
import { createLiveTranscript, LIVE_WRITE_MS } from '../../src/meetings/live-transcript.js';
import { createRecordingSessions } from '../../src/recording/control.js';
import type { Store } from '../../src/store/sqlite.js';
import { meetingClock, settle } from './rig.js';

const FACTS = { contactId: 'ct_x', channelId: 'channel.x', runtimeId: 'meeting', modelId: 'm', rulesHash: 'h' };

/** A file whose writes are answered by the test. */
function rig(run: (write: (tx: Store) => Promise<unknown>) => Promise<unknown>, keep = true) {
  const clock = meetingClock();
  const asked: string[] = [];
  const tx = { run: async (sql: string) => void asked.push(sql.trim().split(/\s+/).slice(0, 3).join(' ')) } as never;
  let writes = 0;
  const live = createLiveTranscript({
    store: {
      transaction: ((write: (tx: Store) => Promise<unknown>) => {
        writes += 1;
        return run(() => write(tx));
      }) as never,
    },
    meetingId: 'meeting-1',
    clock,
    keep,
  });
  const sessions = createRecordingSessions({ sink: live, clock });
  sessions.open('call-1', { mode: 'transcript_only' });
  live.described('call-1', FACTS);
  return { clock, live, sessions, asked, writes: () => writes };
}

const LINE = 'insert into meeting_live_lines';

describe('the words of a running meeting (PANT-4247)', () => {
  it('a line is kept at once while the disk never answers, and many lines are one write', async () => {
    const r = rig(() => new Promise(() => {}));
    for (let i = 0; i < 20; i += 1) r.sessions.noteTurn('call-1', 'party', `line ${i}`);
    expect(r.writes()).toBe(0);
    r.clock.elapse(LIVE_WRITE_MS);
    r.sessions.noteTurn('call-1', 'party', 'one more');
    expect(r.writes()).toBe(1);
    expect(r.sessions.facts('call-1')?.turns).toHaveLength(21);
    expect(await r.sessions.stop('call-1', 'caller_request')).toEqual({ result: 'stopped' });
  });

  it('a write that fails is tried again with the same lines', async () => {
    let fails = true;
    const r = rig(async (write) => {
      await write({} as Store);
      if (fails) throw new Error('the disk is busy');
    });
    r.sessions.noteTurn('call-1', 'party', 'Good morning.');
    r.clock.elapse(LIVE_WRITE_MS);
    await settle();
    fails = false;
    r.asked.length = 0;
    r.clock.elapse(5_000);
    await settle();
    expect(r.asked).toEqual(['insert into meeting_live', LINE]);
    r.clock.elapse(60_000);
    expect(r.writes()).toBe(2);
  });

  it('a stop is written without waiting, and the next conversation of the meeting begins stopped', async () => {
    const r = rig(async (write) => write({} as Store));
    r.sessions.noteTurn('call-1', 'party', 'Please stop recording.');
    await r.sessions.stop('call-1', 'caller_request');
    await settle();
    expect(r.asked).toEqual(['insert into meeting_live', LINE, 'update meeting_live set', 'update meeting_runs set']);
    expect(r.live.silenced()).toBe('caller');
    r.live.dropped();
    r.sessions.open('call-2', { mode: 'audio', stopped: r.live.silenced() });
    r.sessions.noteTurn('call-2', 'party', 'Not for the record.');
    expect(r.sessions.facts('call-2')).toMatchObject({ recordingState: 'stopped', beganStopped: true, turns: [] });
    expect(r.sessions.resumeRefusal('call-2')).toBe('stopped_by_caller');
    expect(r.live.continues('call-2')).toBe('call-1');
  });

  it('a setup interview is never written here, and still goes on as one call', () => {
    const r = rig(async (write) => write({} as Store), false);
    r.sessions.noteTurn('call-1', 'party', 'An answer.');
    r.clock.elapse(60_000);
    expect(r.writes()).toBe(0);
    r.live.dropped();
    r.sessions.open('call-2', { mode: 'transcript_only' });
    expect(r.live.continues('call-2')).toBe('call-1');
  });
});
