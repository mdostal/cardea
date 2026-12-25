// The browser as a phone line without the phone (PANT-3420): what the operator says goes to a listener, whole
// turns go to the carrier-speech session as a carrier's would, and its lines are spoken sentence by sentence
// and played at the pace they are heard. Speaking over a line stops it.
//
// The page keeps only a short lead of audio, so the audio is paced here; and a closing line is heard to its end
// before the page is told the conversation is over.
import type { TtsAdapter } from '@cardea/conversation';
import { PART_TIMEOUT_MS, spokenParts } from '../../adapters/channel/phone-plivo/voice.js';
import type { RelaySocket, RelayTimers } from '../../adapters/voice-runtime/carrier-speech/session.js';
import { downsample } from '../../adapters/voice-runtime/gemini-live/meeting.js';
import { wavPcm } from '../../adapters/voice-runtime/phone-audio.js';
import type { StreamingStt } from '../../contracts/meeting.js';

/** Samples of 16 kHz audio per millisecond, and how the page is fed: 20 ms at a time, 200 ms ahead. */
const PER_MS = 16;
const PUMP_MS = 20;
const LEAD_MS = 200;
/** A listener that stops is opened again; more than this many stops in a minute end the conversation. */
const LISTENER_STOPS = 3;
/** More waiting parts than this is a runaway reply. */
const MAX_PARTS = 32;

export interface BrowserVoiceOptions {
  sessionId: string;
  listening: StreamingStt;
  speech: Pick<TtsAdapter, 'speak' | 'stream' | 'maxChars'>;
  /** Plays 16 kHz mono samples in the page. */
  play(pcm: Int16Array): void;
  /** Aborted once the page is gone. */
  gone: AbortSignal;
  /** The conversation is over: closes the page's side. */
  close(): void;
  clock: { now(): number };
  timers: RelayTimers;
  /** A listener or a voice that failed; never anything that was said. */
  failed(error: unknown): void;
}

export interface BrowserVoice {
  /** The page as the carrier-speech session's socket. */
  readonly relay: RelaySocket;
  /** What the operator says: 16 kHz mono samples. */
  heard(pcm: Int16Array): void;
  /** Resolves once the page's side is closed. */
  readonly finished: Promise<void>;
  stop(): void;
}

export function browserVoice(opts: BrowserVoiceOptions): BrowserVoice {
  const { clock, timers } = opts;
  const over = new AbortController();
  const closers = new Set<() => void>();
  let deliver: (frame: string) => void = () => {};
  let closing = false;
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const stop = (): void => {
    if (over.signal.aborted) return;
    over.abort();
    cut.abort();
    timers.clearInterval(pumping);
    ears.close();
    waiting.length = 0;
    for (const cb of closers) cb();
    opts.close();
    finish();
  };

  // ---- Speaking ------------------------------------------------------------------------------

  /** Audio made and not yet played, and up to when the page has audio. */
  const waiting: Int16Array[] = [];
  let playsUntil = 0;
  /** Parts being made or waiting to be; a barge-in drops them all. */
  let parts = 0;
  let cut = new AbortController();
  let making: Promise<void> = Promise.resolve();

  const speaking = () => parts > 0 || waiting.length > 0 || playsUntil > clock.now();

  const pump = (): void => {
    let budget = (LEAD_MS - Math.max(0, playsUntil - clock.now())) * PER_MS;
    while (budget > 0 && waiting.length > 0) {
      const next = waiting[0] as Int16Array;
      const piece = next.subarray(0, Math.min(next.length, PUMP_MS * PER_MS));
      if (piece.length === next.length) waiting.shift();
      else waiting[0] = next.subarray(piece.length);
      opts.play(piece);
      playsUntil = Math.max(playsUntil, clock.now()) + piece.length / PER_MS;
      budget -= piece.length;
    }
    if (closing && !speaking()) stop();
  };
  const pumping = timers.setInterval(pump, PUMP_MS);

  const speak = (text: string): void => {
    if (++parts > MAX_PARTS) {
      opts.failed(new Error('a reply was too long to speak'));
      stop();
      return;
    }
    const { signal } = cut;
    making = making.then(async () => {
      if (signal.aborted) return;
      try {
        for await (const pcm of samplesOf(opts.speech, text, signal)) {
          if (signal.aborted) return;
          if (pcm.length > 0) waiting.push(pcm);
        }
        if (!signal.aborted) parts--;
      } catch (error) {
        if (signal.aborted) return;
        opts.failed(error);
        stop();
      }
    });
  };

  const interrupt = (): void => {
    if (closing || !speaking()) return;
    cut.abort();
    cut = new AbortController();
    parts = 0;
    waiting.length = 0;
    playsUntil = clock.now();
    deliver(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: '' }));
  };

  // ---- Listening -----------------------------------------------------------------------------

  const stopsAt: number[] = [];
  const open = (): ReturnType<StreamingStt> =>
    opts.listening(
      (text) => {
        if (closing || over.signal.aborted || text.trim() === '') return;
        interrupt();
        deliver(JSON.stringify({ type: 'prompt', voicePrompt: text, last: true }));
      },
      () => {
        if (closing || over.signal.aborted) return;
        const now = clock.now();
        while (stopsAt.length > 0 && (stopsAt[0] as number) < now - 60_000) stopsAt.shift();
        stopsAt.push(now);
        if (stopsAt.length <= LISTENER_STOPS) {
          ears = open();
          return;
        }
        opts.failed(new Error('listening stopped'));
        stop();
      },
      () => {
        if (closing || over.signal.aborted) return;
        interrupt();
        deliver(JSON.stringify({ type: 'prompt', voicePrompt: '...', last: false }));
      },
      // The caller went quiet: the words so far, so the model can start before the turn is final (PANT-3435).
      (words) => {
        if (closing || over.signal.aborted || words.trim() === '') return;
        deliver(JSON.stringify({ type: 'prompt', voicePrompt: words, last: false, quiet: true }));
      },
    );
  let ears = open();

  if (opts.gone.aborted) stop();
  else opts.gone.addEventListener('abort', stop, { once: true });

  return {
    finished,
    stop,
    heard(pcm) {
      if (closing || over.signal.aborted) return;
      ears.push(upsample(pcm));
    },
    relay: {
      isOpen: () => !closing && !over.signal.aborted,
      onClose(cb) {
        closers.add(cb);
      },
      onMessage(cb) {
        deliver = cb;
        cb(JSON.stringify({ type: 'setup', sessionId: opts.sessionId, callSid: opts.sessionId }));
      },
      send(frame) {
        if (over.signal.aborted) return;
        const message = JSON.parse(frame) as { type?: unknown; token?: unknown };
        if (message.type !== 'text' || typeof message.token !== 'string' || !message.token.trim()) return;
        for (const part of spokenParts(message.token, opts.speech.maxChars)) speak(part);
      },
      close() {
        // What was said last is heard first; the pump closes the page after it.
        closing = true;
      },
    },
  };
}

/** One part as 16 kHz samples, as it is made where the voice can stream. */
async function* samplesOf(
  speech: BrowserVoiceOptions['speech'],
  text: string,
  signal: AbortSignal,
): AsyncGenerator<Int16Array> {
  if (speech.stream) {
    let spoke = false;
    try {
      const convert = downsample();
      let odd: Buffer = Buffer.alloc(0);
      for await (const bytes of speech.stream({ text, timeoutMs: PART_TIMEOUT_MS, signal })) {
        const whole = Buffer.concat([odd, bytes]);
        const even = whole.byteLength - (whole.byteLength % 2);
        odd = whole.subarray(even);
        const pcm = int16(convert(int16(whole.subarray(0, even))));
        if (pcm.length > 0) spoke = true;
        yield pcm;
      }
      return;
    } catch (error) {
      // Nothing was heard yet, so the whole line can still be made.
      if (spoke || signal.aborted) throw error;
    }
  }
  const { audio } = await speech.speak({ text, format: 'wav', timeoutMs: PART_TIMEOUT_MS, signal });
  const wav = wavPcm(audio);
  if (!wav || wav.rate <= 0) throw new Error('the voice gave audio that is not 16-bit PCM WAV');
  const samples = int16(wav.pcm);
  if (wav.rate === 24000) return yield int16(downsample()(samples));
  const out = new Int16Array(Math.floor((samples.length * 1000 * PER_MS) / wav.rate));
  for (let i = 0; i < out.length; i++) out[i] = samples[Math.floor((i * wav.rate) / (1000 * PER_MS))] ?? 0;
  yield out;
}

function int16(bytes: Buffer): Int16Array {
  const out = new Int16Array(Math.floor(bytes.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(i * 2);
  return out;
}

/** 16 kHz to the listener's 24 kHz: three samples for every two, by linear interpolation. */
function upsample(pcm: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor((pcm.length * 3) / 2));
  for (let i = 0; i < out.length; i++) {
    const at = (i * 2) / 3;
    const low = Math.floor(at);
    const a = pcm[low] ?? 0;
    out[i] = Math.round(a + ((pcm[low + 1] ?? a) - a) * (at - low));
  }
  return out;
}
