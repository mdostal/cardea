// PANT-3420: the browser as a phone line without the phone. Lines are played at the pace they are heard, a word
// from the operator stops them, a closing line is heard to its end, and a listener that stops is opened again.
import { expect, it, vi } from 'vitest';
import { type BrowserVoiceOptions, browserVoice } from '../../src/channels/local/browser-voice.js';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { settle } from '../support/fake-relay.js';
import { fakeClock } from '../support/scripted-conversation.js';

/** One second of 24 kHz samples for each part. */
const SECOND = Buffer.alloc(48_000, 1);

function rig(speech?: Partial<BrowserVoiceOptions['speech']>) {
  const time = fakeClock();
  const ears: {
    final(text: string): void;
    failed(): void;
    heard?(): void;
    quiet?(words: string): void;
    pushed: number;
    closed: boolean;
  }[] = [];
  const listening: StreamingStt = (final, failed, heard, quiet) => {
    const ear = { final, failed, ...(heard ? { heard } : {}), ...(quiet ? { quiet } : {}), pushed: 0, closed: false };
    ears.push(ear);
    return {
      push: (samples) => {
        ear.pushed += samples.length;
      },
      close: () => {
        ear.closed = true;
      },
    };
  };
  const gone = new AbortController();
  const spoken: string[] = [];
  let played = 0;
  const close = vi.fn();
  const failed = vi.fn();
  const voice = browserVoice({
    sessionId: 'talk-1',
    listening,
    speech: {
      maxChars: 200,
      speak: async () => {
        throw new Error('streams');
      },
      async *stream({ text }) {
        spoken.push(text);
        // An odd split: a sample may arrive in two pieces.
        yield SECOND.subarray(0, 1001);
        yield SECOND.subarray(1001);
      },
      ...speech,
    },
    play: (pcm) => {
      played += pcm.length;
    },
    gone: gone.signal,
    close,
    clock: time.clock,
    timers: time.timers,
    failed,
  });
  const frames: { type: string; [key: string]: unknown }[] = [];
  voice.relay.onMessage((text) => frames.push(JSON.parse(text)));
  const elapse = async (ms: number) => {
    for (let at = 0; at < ms; at += 20) {
      await settle();
      time.elapse(20);
    }
    await settle();
  };
  const say = (token: string) => voice.relay.send(JSON.stringify({ type: 'text', token, last: true }));
  return { voice, ears, gone, spoken, close, failed, frames, elapse, say, playedMs: () => played / 16 };
}

it('plays each sentence at the pace it is heard, a short lead ahead', async () => {
  const r = rig();
  expect(r.frames).toEqual([{ type: 'setup', sessionId: 'talk-1', callSid: 'talk-1' }]);
  r.say('The first sentence is here. The second sentence follows it.');
  await r.elapse(500);
  expect(r.spoken).toEqual(['The first sentence is here.', 'The second sentence follows it.']);
  expect(r.playedMs()).toBeGreaterThanOrEqual(500);
  expect(r.playedMs()).toBeLessThanOrEqual(740);
  await r.elapse(2000);
  expect(Math.round(r.playedMs())).toBe(2000);
});

it('hears the operator at the listener’s rate, and a word from them stops what is being said', async () => {
  const r = rig();
  r.voice.heard(new Int16Array(320));
  expect(r.ears[0]?.pushed).toBe(480);
  r.say('A long answer that nobody asked for at all.');
  await r.elapse(300);
  r.ears[0]?.heard?.();
  const at = r.playedMs();
  await r.elapse(1000);
  expect(r.playedMs()).toBe(at);
  r.ears[0]?.final('Stop, please.');
  expect(r.frames.slice(1).map((f) => [f.type, f.last])).toEqual([
    ['interrupt', undefined],
    ['prompt', false],
    ['prompt', true],
  ]);
  // Nothing is being said now, so the whole turn is no interruption.
  expect(r.frames.at(-1)?.voicePrompt).toBe('Stop, please.');
});

it('tells the words so far when the operator goes quiet, and the whole turn after (PANT-3435)', async () => {
  const r = rig();
  r.ears[0]?.quiet?.('Is Ada');
  r.ears[0]?.quiet?.('   ');
  r.ears[0]?.final('Is Ada in?');
  expect(r.frames.filter((f) => f.type === 'prompt').map((f) => [f.type, f.voicePrompt, f.last, f.quiet])).toEqual([
    ['prompt', 'Is Ada', false, true],
    ['prompt', 'Is Ada in?', true, undefined],
  ]);
});

it('a closing line is heard to its end before the page is told', async () => {
  const r = rig();
  r.say('Thank you for calling, goodbye.');
  r.voice.relay.close(1000);
  expect(r.voice.relay.isOpen()).toBe(false);
  await r.elapse(900);
  expect(r.close).not.toHaveBeenCalled();
  r.ears[0]?.final('One more thing');
  expect(r.frames).toHaveLength(1);
  await r.elapse(300);
  await r.voice.finished;
  expect(Math.round(r.playedMs())).toBe(1000);
  expect(r.close).toHaveBeenCalledTimes(1);
  expect(r.ears[0]?.closed).toBe(true);
});

it('opens a listener that stopped again, and ends when it keeps stopping', async () => {
  const r = rig();
  for (let i = 0; i < 3; i++) r.ears.at(-1)?.failed();
  expect(r.ears).toHaveLength(4);
  expect(r.failed).not.toHaveBeenCalled();
  r.ears.at(-1)?.failed();
  await r.voice.finished;
  expect(r.failed).toHaveBeenCalledTimes(1);
  expect(r.close).toHaveBeenCalledTimes(1);
});

it('a page that is gone ends it, and a voice that fails ends it with a note', async () => {
  const left = rig();
  const closed = vi.fn();
  left.voice.relay.onClose(closed);
  left.gone.abort();
  await left.voice.finished;
  expect(closed).toHaveBeenCalledTimes(1);

  const broken = rig({
    // biome-ignore lint/correctness/useYield: it fails before any sound.
    async *stream() {
      throw new Error('no voice');
    },
  });
  broken.say('Hello there, everyone.');
  await broken.elapse(100);
  expect(broken.failed).toHaveBeenCalledTimes(1);
  expect(broken.close).toHaveBeenCalledTimes(1);
});
