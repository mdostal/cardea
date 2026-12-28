import { describe, expect, it } from 'vitest';
import { CHANNEL } from '../support/record-events.js';
import {
  bearer,
  FULL_TOKEN,
  fixture,
  heard,
  openStream,
  SESSION,
  started,
  streamPath,
  streamServer,
} from './support.js';

describe('event stream replay', () => {
  it('names the channel, and marks text after a recording stop as not stored, also after a reconnect', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    f.bus.publish(started()); // 1
    f.bus.publish(heard(1, 'before')); // 2
    f.bus.publish({
      ...heard(1),
      type: 'recording.state',
      data: { from: 'recording', to: 'stopped', reason: 'caller_request' },
    } as Parameters<typeof f.bus.publish>[0]); // 3
    f.bus.publish(heard(2, 'after')); // 4
    const read = async (lastEventId: string, count: number) => {
      const reader = await openStream(port, streamPath(), { ...bearer(FULL_TOKEN), 'last-event-id': lastEventId });
      if (count > 4 - Number(lastEventId)) f.bus.publish(heard(3, 'live')); // 5
      const frames = await reader.waitForFrames(count);
      reader.close();
      return frames.map((frame) => JSON.parse(frame.data[0] ?? ''));
    };
    const all = await read('0', 4);
    expect(all.map((body) => body.stored)).toEqual([undefined, undefined, undefined, false]);
    expect(all.every((body) => body.channel.id === CHANNEL.id && body.channel.kind === CHANNEL.kind)).toBe(true);
    // The page saw the stop before it reconnected; what it is sent now is still marked.
    expect((await read('3', 2)).map((body) => body.stored)).toEqual([false, false]);
  });

  it('resume after the last seen id', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    f.bus.publish(started()); // seq 1
    for (let turn = 1; turn <= 9; turn++) f.bus.publish(heard(turn)); // seq 2..10

    const reader = await openStream(port, streamPath(), { ...bearer(FULL_TOKEN), 'last-event-id': '7' });
    expect(reader.response.statusCode).toBe(200);
    const replayed = await reader.waitForFrames(3);
    expect(replayed.map((fr) => fr.id)).toEqual(['8', '9', '10']);

    // Live events follow with no gap and no duplicate.
    f.bus.publish(heard(10));
    f.bus.publish(heard(11));
    const all = await reader.waitForFrames(5);
    expect(all.map((fr) => fr.id)).toEqual(['8', '9', '10', '11', '12']);
    expect(new Set(all.map((fr) => fr.id)).size).toBe(all.length);
    reader.close();
  });

  it('events published while the replay is read are sent once, after it', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const f = fixture({
      // A session the journal no longer holds is read from the store; hold that read open.
      store: {
        async listEvents(_scope, _session, afterSeq) {
          await gate;
          if (afterSeq >= 2) return [];
          return [{ seq: 2, type: 'turn.heard', at: '2026-12-12T10:00:00.000Z', data: { turn: 1, modality: 'text' } }];
        },
      },
    });
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath('studio', 'sess-0099'), {
      ...bearer(FULL_TOKEN),
      'last-event-id': '1',
    });
    // Published during the replay: seq 1 (already seen) and 2 (also in the replay) are dropped; 3 is new.
    f.bus.publish(started('sess-0099')); // seq 1
    f.bus.publish(heard(1, undefined, 'sess-0099')); // seq 2
    f.bus.publish(heard(2, undefined, 'sess-0099')); // seq 3
    release();
    const frames = await reader.waitForFrames(2);
    expect(frames.map((fr) => fr.id)).toEqual(['2', '3']);
    reader.close();
  });

  it('a stream for one session carries only that session', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    f.bus.publish(started());
    f.bus.publish(started('sess-0002'));
    const reader = await openStream(port, streamPath('studio', SESSION), bearer(FULL_TOKEN));
    f.bus.publish(heard(1, undefined, 'sess-0002'));
    f.bus.publish(heard(1));
    const frames = await reader.waitForFrames(2);
    expect(frames.map((fr) => JSON.parse(fr.data[0] ?? '').sessionId)).toEqual([SESSION, SESSION]);
    reader.close();
  });
});
