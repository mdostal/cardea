// The suite every `stt` adapter passes (D24). It asks the instance what it takes and holds it to that,
// so it has no case for one adapter. Imports no test framework.
import {
  type HeardPhrase,
  type ListenRequest,
  STT_ENCODINGS,
  type SttAdapter,
  type SttEncoding,
  type SttError,
} from '../stt.js';
import { type ConformanceRunner, defineConformance, type Harness } from './conformance.js';

/** What the suite uses of a test framework's matchers. */
interface Matchers {
  toBe(expected: unknown): unknown;
  toEqual(expected: unknown): unknown;
  toBeGreaterThan(expected: number): unknown;
}
type ListenExpect = (value: unknown) => Matchers;

/** How long the suite waits for a phrase or an error before calling the stream silent. */
const WAIT_MS = 5_000;

/** One stream under test: what it delivered, and a wait for its first final phrase or error. */
interface Heard {
  phrases: HeardPhrase[];
  errors: SttError[];
  request: ListenRequest;
  settled(): Promise<void>;
}

function hearing(encoding: SttEncoding, signal: AbortSignal = new AbortController().signal): Heard {
  const phrases: HeardPhrase[] = [];
  const errors: SttError[] = [];
  let wake = () => {};
  const done = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const request: ListenRequest = {
    encoding,
    sampleRate: 8_000,
    signal,
    onPhrase(phrase) {
      phrases.push(phrase);
      if (phrase.final) wake();
    },
    onError(error) {
      errors.push(error);
      wake();
    },
  };
  return {
    phrases,
    errors,
    request,
    settled: () =>
      Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, WAIT_MS).unref?.())]),
  };
}

/** A tenth of a second of quiet audio in `encoding` at 8 kHz. */
function audioOf(encoding: SttEncoding): Uint8Array {
  return encoding === 'mulaw' ? new Uint8Array(800).fill(0xff) : new Uint8Array(1_600);
}

/** The kind of the `SttError` a call threw, or what happened instead. */
function thrownKind(call: () => unknown): string {
  try {
    call();
    return 'it listened';
  } catch (error) {
    const { name, kind } = error as { name?: unknown; kind?: unknown };
    return name === 'SttError' ? String(kind) : `not an SttError: ${String(name)}`;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the suite on an adapter whose provider, faked by the caller, hears a phrase in any audio it is sent. */
export const sttConformance: ConformanceRunner<ListenExpect> = defineConformance(
  'stt',
  (adapter, h: Harness<ListenExpect>) => {
    const ears = async () => (await adapter()) as SttAdapter;

    h.it('names itself, its encodings and its buffer', async () => {
      const stt = await ears();
      h.expect(/^stt\.[a-z0-9_-]+$/.test(stt.id)).toBe(true);
      h.expect(stt.encodings.length).toBeGreaterThan(0);
      h.expect(stt.encodings.filter((encoding) => !STT_ENCODINGS.includes(encoding))).toEqual([]);
      h.expect(stt.maxBufferedBytes).toBeGreaterThan(0);
    });

    h.it('hears a final phrase in every encoding it takes', async () => {
      const stt = await ears();
      for (const encoding of stt.encodings) {
        const heard = hearing(encoding);
        const stream = stt.listen(heard.request);
        stream.audio(audioOf(encoding));
        await heard.settled();
        stream.close();
        h.expect(heard.errors.map((error) => error.kind)).toEqual([]);
        const finals = heard.phrases.filter((phrase) => phrase.final);
        h.expect(finals.length).toBeGreaterThan(0);
        h.expect(finals.every((phrase) => phrase.text.trim().length > 0)).toBe(true);
      }
    });

    h.it('refuses an encoding it does not take and a caller that has gone', async () => {
      const stt = await ears();
      for (const other of STT_ENCODINGS.filter((candidate) => !stt.encodings.includes(candidate))) {
        h.expect(thrownKind(() => stt.listen(hearing(other).request))).toBe('unsupported_audio');
      }
      const [encoding] = stt.encodings as [SttEncoding];
      h.expect(thrownKind(() => stt.listen(hearing(encoding, AbortSignal.abort()).request))).toBe('cancelled');
    });

    h.it('ends with overflow rather than hold more than its buffer', async () => {
      const stt = await ears();
      const [encoding] = stt.encodings as [SttEncoding];
      const heard = hearing(encoding);
      const stream = stt.listen(heard.request);
      stream.audio(new Uint8Array(stt.maxBufferedBytes + 1));
      await heard.settled();
      stream.close();
      h.expect(heard.errors.map((error) => error.kind)).toEqual(['overflow']);
      const after = heard.phrases.length;
      stream.audio(audioOf(encoding));
      await pause(50);
      h.expect(heard.phrases.length).toBe(after);
    });

    h.it('delivers nothing once closed or once the caller has gone', async () => {
      const stt = await ears();
      const [encoding] = stt.encodings as [SttEncoding];
      const closed = hearing(encoding);
      const stream = stt.listen(closed.request);
      stream.close();
      stream.audio(audioOf(encoding));
      stream.close();

      const caller = new AbortController();
      const gone = hearing(encoding, caller.signal);
      const aborted = stt.listen(gone.request);
      caller.abort();
      aborted.audio(audioOf(encoding));

      await pause(100);
      h.expect(closed.phrases.length + closed.errors.length).toBe(0);
      h.expect(gone.phrases.length + gone.errors.length).toBe(0);
    });
  },
);
