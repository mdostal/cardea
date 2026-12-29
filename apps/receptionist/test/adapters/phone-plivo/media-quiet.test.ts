// PANT-4143, PANT-4144 on the Plivo line: the last words are sent before the stream closes, a sound that is no word
// interrupts nothing, and an interruption says how much was heard, so an unheard question does not count as asked.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mediaBridge, type Speech } from '../../../src/adapters/channel/phone-plivo/media.js';
import type { PublicSocket } from '../../../src/contracts/public-routes.js';
import { muLawEncode } from '../../../src/room-sound/pcm.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const loud = (ms: number) => muLawEncode(Int16Array.from({ length: ms * 8 }, (_, i) => 9000 * Math.sin(i / 3)));

function line(makeMs = 0) {
  const sent: string[] = [];
  let open = true;
  const socket: PublicSocket = {
    onMessage: () => undefined,
    onClose: () => undefined,
    send: (text) => void sent.push((JSON.parse(text) as { event: string }).event),
    close: () => {
      open = false;
      sent.push('closed');
    },
    isOpen: () => open,
  };
  let phrase: (text: string, last: boolean) => void = () => undefined;
  const speech: Speech = {
    listen: (onPhrase) => {
      phrase = onPhrase;
      return { audio: () => undefined, close: () => undefined };
    },
    speak: async () => {
      if (makeMs > 0) await new Promise((resolve) => setTimeout(resolve, makeMs));
      return loud(2000);
    },
  };
  const bridge = mediaBridge(socket, 's1', 'c1', speech);
  const frames: Record<string, unknown>[] = [];
  bridge.relay.onMessage((text) => void frames.push(JSON.parse(text)));
  const say = (token: string) => bridge.relay.send(JSON.stringify({ type: 'text', token }));
  const audio = (bytes: Buffer) =>
    bridge.frame(
      JSON.stringify({
        event: 'media',
        streamId: 's1',
        media: { track: 'inbound', payload: bytes.toString('base64') },
      }),
    );
  return { sent, bridge, frames, say, audio, phrase: (text: string, last = false) => phrase(text, last) };
}

const interrupts = (frames: Record<string, unknown>[]) => frames.filter((frame) => frame.type === 'interrupt');

it('sends the closing words before it closes the stream', async () => {
  const l = line();
  l.say('Sorry, I have not heard anything.');
  l.bridge.relay.close(1000);
  await vi.advanceTimersByTimeAsync(5000);
  expect(l.sent.indexOf('playAudio')).toBeGreaterThanOrEqual(0);
  expect(l.sent.at(-1)).toBe('closed');
});

it('is not interrupted by a sound without words', async () => {
  const l = line();
  l.say('What is your name?');
  await vi.advanceTimersByTimeAsync(500);
  l.phrase('  ');
  expect(interrupts(l.frames)).toEqual([]);
  expect(l.sent).not.toContain('clearAudio');
});

it('says how much was heard before the interruption: nothing, or the words so far', async () => {
  const early = line(300);
  early.say('What is your name?');
  await vi.advanceTimersByTimeAsync(50);
  early.phrase('and also');
  expect(interrupts(early.frames)).toEqual([{ type: 'interrupt', utteranceUntilInterrupt: '' }]);

  const late = line();
  late.say('Thanks. What is your name?');
  await vi.advanceTimersByTimeAsync(1000);
  late.phrase('and also');
  expect(interrupts(late.frames)).toEqual([{ type: 'interrupt', utteranceUntilInterrupt: 'Thanks. What' }]);
});

it('tells the session at most once a second that something can be heard', () => {
  const l = line();
  for (let i = 0; i < 40; i++) {
    l.audio(loud(50));
    vi.advanceTimersByTime(50);
  }
  l.audio(Buffer.alloc(400, 0xff));
  expect(l.frames.filter((frame) => frame.type === 'sound')).toHaveLength(2);
});
