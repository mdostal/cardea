// PANT-2932: a Plivo call heard through the receptionist's `stt` adapter. The line's mu-law goes as it is to
// an adapter that takes it and as 16-bit PCM to one that takes PCM only; a listener that fails ends the call
// with the speech failure line and is logged by kind only. PANT-4160: a failure that may pass opens the listener
// again, which hears again what no finished phrase holds yet; only when that keeps failing does the call end.
import { type ListenRequest, type SttAdapter, SttError } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import {
  adapterListening,
  hearsPhone,
  LISTEN_AGAIN,
  PHRASE_MAX_CHARS,
  unheard,
} from '../../../src/adapters/channel/phone-plivo/listening.js';
import type { Speech } from '../../../src/adapters/channel/phone-plivo/media.js';
import { muLawEncode } from '../../../src/room-sound/pcm.js';

const voice: Speech = {
  listen() {
    throw new Error('the voice does not listen');
  },
  async speak() {
    return Buffer.from([1]);
  },
};

/** An adapter that gives each request to `answer`, and remembers what it was sent. */
function recording(encodings: SttAdapter['encodings'], answer: (req: ListenRequest, bytes: Uint8Array) => void) {
  const requests: ListenRequest[] = [];
  const sent: Uint8Array[] = [];
  let closed = 0;
  const stt: SttAdapter = {
    id: 'stt.recording',
    encodings,
    maxBufferedBytes: 64_000,
    listen(req) {
      requests.push(req);
      return {
        audio(bytes) {
          sent.push(bytes);
          answer(req, bytes);
        },
        close() {
          closed++;
        },
      };
    },
  };
  return { stt, requests, sent, closed: () => closed };
}

function logged() {
  const lines: { obj: Record<string, unknown>; msg: string }[] = [];
  return { lines, warn: (obj: Record<string, unknown>, msg: string) => lines.push({ obj, msg }) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

it('sends the line as mu-law at 8 kHz and passes interim and final phrases on', async () => {
  const ears = recording(['mulaw', 'pcm16'], (req) => {
    req.onPhrase({ text: 'I would', final: false });
    req.onPhrase({ text: '  ', final: true });
    req.onPhrase({ text: 'I would like a meeting', final: true });
  });
  const received: [string, boolean][] = [];
  const stream = adapterListening(ears.stt, voice).listen(
    (text, last) => received.push([text, last]),
    () => {
      throw new Error('no failure');
    },
  );
  stream.audio(Buffer.from([0xff, 0x00]));
  expect(ears.requests[0]).toMatchObject({ encoding: 'mulaw', sampleRate: 8000 });
  expect([...(ears.sent[0] ?? [])]).toEqual([0xff, 0x00]);
  // An empty final phrase is not a turn.
  expect(received).toEqual([
    ['I would', false],
    ['I would like a meeting', true],
  ]);
  stream.close();
  expect(ears.requests[0]?.signal.aborted).toBe(true);
  expect(ears.closed()).toBe(1);
});

it('converts the line to 16-bit PCM for an adapter that takes no mu-law', () => {
  const ears = recording(['pcm16'], () => {});
  const stream = adapterListening(ears.stt, voice).listen(
    () => {},
    () => {},
  );
  stream.audio(Buffer.from([0xff, 0x00, 0x80]));
  expect(ears.requests[0]?.encoding).toBe('pcm16');
  const pcm = Buffer.from(ears.sent[0] ?? []);
  expect(pcm.length).toBe(6);
  // Mu-law 0xff is silence; 0x00 and 0x80 are the loudest negative and positive samples.
  expect(pcm.readInt16LE(0)).toBe(0);
  expect(pcm.readInt16LE(2)).toBeLessThan(-30_000);
  expect(pcm.readInt16LE(4)).toBeGreaterThan(30_000);
  stream.close();
});

it('fails the call once, by kind only, when the listener errs, refuses or gives too long a phrase', async () => {
  const caller = 'my card number is 4111 1111 1111 1111';
  const cases: [string, ReturnType<typeof recording>['stt']][] = [
    [
      'auth',
      recording(['mulaw'], (req) => {
        req.onError(new SttError('auth', 'stt.recording: auth'));
        req.onError(new SttError('unavailable', 'stt.recording: unavailable'));
      }).stt,
    ],
    [
      'invalid_output',
      recording(['mulaw'], (req) => req.onPhrase({ text: caller.repeat(PHRASE_MAX_CHARS), final: true })).stt,
    ],
    ['unavailable', unheard],
    [
      'invalid_output',
      recording(['mulaw'], () => {
        throw new Error(caller);
      }).stt,
    ],
  ];
  for (const [kind, stt] of cases) {
    const log = logged();
    const received: string[] = [];
    let failed = 0;
    const stream = adapterListening(stt, voice, log).listen(
      (text) => received.push(text),
      () => failed++,
    );
    stream.audio(Buffer.from([0xff]));
    stream.audio(Buffer.from([0xff]));
    await tick();
    expect(failed, kind).toBe(1);
    expect(received).toEqual([]);
    expect(log.lines).toEqual([
      { obj: { adapterId: stt.id, kind, attempt: 0 }, msg: 'Plivo call speech-to-text adapter failed' },
    ]);
    expect(JSON.stringify(log.lines)).not.toContain('4111');
    stream.close();
  }
});

it('hears a phone line only through mu-law or PCM', () => {
  const ids = (encodings: SttAdapter['encodings']) => hearsPhone({ ...unheard, encodings });
  expect(ids(['mulaw'])).toBe(true);
  expect(ids(['pcm16'])).toBe(true);
  expect(ids([] as unknown as SttAdapter['encodings'])).toBe(false);
});

const VOICE = muLawEncode(Int16Array.from({ length: 160 }, (_, i) => (i % 2 ? 9000 : -9000)));
const QUIET = muLawEncode(new Int16Array(160));
const failure = (kind: 'timeout' | 'unavailable' | 'rate_limit' | 'overflow') => new SttError(kind, `stt: ${kind}`);

afterEach(() => {
  vi.useRealTimers();
});

it.each(['timeout', 'unavailable', 'rate_limit', 'overflow'] as const)(
  'opens a listener again after %s, and it hears what was said meanwhile and before',
  async (kind) => {
    vi.useFakeTimers();
    const ears = recording(['mulaw'], () => {});
    const log = logged();
    const received: [string, boolean][] = [];
    const fail = vi.fn();
    const stream = adapterListening(ears.stt, voice, log).listen((text, last) => received.push([text, last]), fail);
    for (let i = 0; i < 100; i++) stream.audio(QUIET);
    for (let i = 0; i < 40; i++) stream.audio(VOICE);
    ears.requests[0]?.onError(failure(kind));
    // Said while no listener is there.
    stream.audio(VOICE);
    await vi.advanceTimersByTimeAsync(0);
    expect(ears.requests).toHaveLength(2);
    expect(ears.requests[0]?.signal.aborted).toBe(true);
    const again = ears.sent.slice(140);
    expect(again.filter((bytes) => bytes === VOICE)).toHaveLength(41);
    // A little of the quiet before the voice, not all of it.
    expect(again.length).toBeLessThan(41 + 25);
    // What the given-up listener still says is not heard twice.
    ears.requests[0]?.onPhrase({ text: 'late', final: true });
    ears.requests[1]?.onPhrase({ text: 'My name is Robin', final: true });
    expect(received).toEqual([['My name is Robin', true]]);
    expect(fail).not.toHaveBeenCalled();
    expect(log.lines).toEqual([
      { obj: { adapterId: 'stt.recording', kind, attempt: 1 }, msg: 'Plivo call speech-to-text adapter opened again' },
    ]);
    // A finished phrase is not heard again by the next one.
    const before = ears.sent.length;
    ears.requests[1]?.onError(failure(kind));
    await vi.advanceTimersByTimeAsync(0);
    expect(ears.requests).toHaveLength(3);
    expect(ears.sent).toHaveLength(before);
    stream.close();
  },
);

it('ends the call only after every try failed, once, and tries afresh after words were heard', async () => {
  vi.useFakeTimers();
  const ears = recording(['mulaw'], () => {});
  const fail = vi.fn();
  const stream = adapterListening(ears.stt, voice).listen(() => {}, fail);
  const breakLast = async () => {
    ears.requests.at(-1)?.onError(failure('timeout'));
    await vi.advanceTimersByTimeAsync(4000);
  };
  await breakLast();
  await breakLast();
  ears.requests.at(-1)?.onPhrase({ text: 'Hello', final: true });
  for (let i = 0; i < LISTEN_AGAIN; i++) await breakLast();
  expect(fail).not.toHaveBeenCalled();
  await breakLast();
  expect(fail).toHaveBeenCalledTimes(1);
  const { length } = ears.requests;
  await breakLast();
  expect(ears.requests).toHaveLength(length);
  expect(fail).toHaveBeenCalledTimes(1);
});

it('gives up a listener that breaks again and again, however much it heard in between', async () => {
  vi.useFakeTimers();
  const ears = recording(['mulaw'], () => {});
  const fail = vi.fn();
  adapterListening(ears.stt, voice).listen(() => {}, fail);
  for (let i = 0; i < 40 && fail.mock.calls.length === 0; i++) {
    ears.requests.at(-1)?.onPhrase({ text: 'Hello', final: true });
    ears.requests.at(-1)?.onError(failure('unavailable'));
    await vi.advanceTimersByTimeAsync(4000);
  }
  expect(fail).toHaveBeenCalledTimes(1);
  expect(ears.requests).toHaveLength(21);
});

it('does not listen again once the call is over', async () => {
  vi.useFakeTimers();
  const ears = recording(['mulaw'], () => {});
  const stream = adapterListening(ears.stt, voice).listen(
    () => {},
    () => {},
  );
  ears.requests[0]?.onError(failure('timeout'));
  stream.close();
  await vi.advanceTimersByTimeAsync(5000);
  expect(ears.requests).toHaveLength(1);
});
