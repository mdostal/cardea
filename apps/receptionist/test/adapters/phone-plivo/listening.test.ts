// PANT-2932: a Plivo call heard through the receptionist's `stt` adapter. The line's mu-law goes as it is to
// an adapter that takes it and as 16-bit PCM to one that takes PCM only; a listener that fails ends the call
// with the speech failure line and is logged by kind only.
import { type ListenRequest, type SttAdapter, SttError } from '@cardea/conversation';
import { expect, it } from 'vitest';
import {
  adapterListening,
  hearsPhone,
  PHRASE_MAX_CHARS,
  unheard,
} from '../../../src/adapters/channel/phone-plivo/listening.js';
import type { Speech } from '../../../src/adapters/channel/phone-plivo/media.js';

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
      'rate_limit',
      recording(['mulaw'], (req) => {
        req.onError(new SttError('rate_limit', 'stt.recording: rate_limit'));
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
    expect(log.lines).toEqual([{ obj: { adapterId: stt.id, kind }, msg: 'Plivo call speech-to-text adapter failed' }]);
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
