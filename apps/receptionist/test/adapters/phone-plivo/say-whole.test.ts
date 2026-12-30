// PANT-4294: the recording of a Plivo call starts when its announcement was heard. Words that made no sound, or that
// the carrier never said it played, were not heard, and then nothing is recorded.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaBridge, type Speech } from '../../../src/adapters/channel/phone-plivo/media.js';
import type { PublicSocket } from '../../../src/contracts/public-routes.js';

const SOUND = Buffer.alloc(800, 0x20);

async function announce(
  sounds: Buffer[],
  plays: 'all' | 'first' | 'none',
  parts = sounds.length,
  behind = false,
): Promise<boolean> {
  let made = 0;
  let marks = 0;
  const speech: Speech = {
    listen: () => ({ audio() {}, close() {} }),
    speak: async () => sounds[made++] ?? Buffer.alloc(0),
    parts: () => Array.from({ length: parts }, (_, i) => `Part ${i}.`),
  };
  let bridge: ReturnType<typeof mediaBridge>;
  const socket = {
    isOpen: () => true,
    send(frame: string) {
      const { event, name } = JSON.parse(frame);
      if (event !== 'checkpoint') return;
      marks += 1;
      if (plays === 'all' || (plays === 'first' && marks === 1))
        setTimeout(() => bridge.frame(JSON.stringify({ event: 'playedStream', streamId: 's', name })), 100);
    },
    close() {},
    onClose() {},
    onMessage() {},
  } as unknown as PublicSocket;
  bridge = mediaBridge(socket, 's', 'c', speech);
  const heard = bridge.sayWhole(() => bridge.relay.send(JSON.stringify({ type: 'text', token: 'Announcement.' })));
  if (behind) bridge.relay.send(JSON.stringify({ type: 'text', token: 'Reply.' }));
  await vi.advanceTimersByTimeAsync(20_000);
  return heard;
}

describe('an announcement counts as heard', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('when every part of it made sound and was played', async () => {
    expect(await announce([SOUND], 'all')).toBe(true);
    expect(await announce([SOUND, SOUND], 'all')).toBe(true);
  });

  it('when a greeting or a reply waits behind it, whatever becomes of that', async () => {
    expect(await announce([SOUND, SOUND], 'all', 1, true)).toBe(true);
    expect(await announce([SOUND, SOUND], 'first', 1, true)).toBe(true);
    expect(await announce([SOUND, Buffer.alloc(0)], 'all', 1, true)).toBe(true);
    // The announcement itself still has to be heard.
    expect(await announce([Buffer.alloc(0), SOUND], 'all', 1, true)).toBe(false);
  });

  it('not when it made no sound, though nothing failed', async () => {
    expect(await announce([Buffer.alloc(0)], 'all')).toBe(false);
    expect(await announce([SOUND, Buffer.alloc(0)], 'all')).toBe(false);
    expect(await announce([], 'all')).toBe(false);
  });

  it('not when the carrier never says that it was played', async () => {
    expect(await announce([SOUND], 'none')).toBe(false);
    expect(await announce([SOUND, SOUND], 'first')).toBe(false);
  });
});
