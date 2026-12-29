// A Plivo call heard by the receptionist's own speech-to-text adapter (PANT-2932, D16-D19): the caller's
// 8 kHz mu-law goes to the `stt` capability as it arrives (as 16-bit PCM when the adapter takes no mu-law),
// and its phrases reach the conversation as the channel's own listener gave them. A listener that fails
// is opened again (PANT-4160); one that keeps failing ends the call with the speech failure line. Caller audio never goes to a provider the operator did not
// choose. Failures are logged by kind only.
import { type SttAdapter, SttError, type SttErrorKind } from '@cardea/conversation';
import { muLawDecode } from '../../../room-sound/pcm.js';
import { LINE_RATE, mulawToLinear } from '../../../speech/telephone-audio.js';
import { isVoice } from '../../stt/google.js';
import type { Speech } from './media.js';
import type { VoiceLog } from './voice.js';

/** The longest phrase the conversation takes from a listener, as from the channel's own. */
export const PHRASE_MAX_CHARS = 3000;

/** 8 kHz mu-law as 16-bit little-endian PCM. */
function linearOf(bytes: Uint8Array): Buffer {
  const out = Buffer.alloc(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) out.writeInt16LE(mulawToLinear(bytes[i] ?? 0xff), i * 2);
  return out;
}

const kindOf = (error: unknown): SttErrorKind => (error instanceof SttError ? error.kind : 'invalid_output');

/** True when `stt` can hear a phone line: it takes mu-law, or PCM the channel converts it to. */
export const hearsPhone = (stt: SttAdapter): boolean =>
  stt.encodings.includes('mulaw') || stt.encodings.includes('pcm16');

/** The listener of a call whose stt adapter is set but cannot be made or cannot hear a phone line. */
export const unheard: SttAdapter = Object.freeze({
  id: 'stt.unheard',
  encodings: Object.freeze(['mulaw' as const]),
  maxBufferedBytes: 1,
  listen(): never {
    throw new SttError('unavailable', 'stt: unavailable');
  },
});

/** Failures that may be over a moment later: the listener is opened again. Any other ends the call at once. */
const PASSING: ReadonlySet<SttErrorKind> = new Set(['timeout', 'unavailable', 'rate_limit', 'overflow']);
/** Tries in a row after a failure, and how long the second and later ones wait. */
export const LISTEN_AGAIN = 5;
/** Together about eight seconds of refusals: a line that drops for a moment is back by then. */
const LISTEN_AGAIN_MS = [0, 400, 1200, 2500, 4000];
/** Failures of one call after which the listener is given up, however well it did in between. */
const LISTEN_FAILURES_MAX = 20;
/** A listener that ran this long without a failure worked, words or no words. */
const WORKED_MS = 20_000;
/** Sound kept from before a voice, so that its first letters are not cut off. */
const BEFORE_VOICE_BYTES = (LINE_RATE / 1000) * 400;

/**
 * What the caller said and no final phrase holds yet, so that a new listener hears it whole (PANT-4160). Quiet before
 * the first voice is not kept, and past `max` bytes the oldest goes.
 */
function unwritten(max: number) {
  let kept: Buffer[] = [];
  let size = 0;
  let voiced = false;
  const trim = (most: number) => {
    while (kept.length > 1 && size - (kept[0]?.length ?? 0) >= most) size -= kept.shift()?.length ?? 0;
  };
  return {
    add(bytes: Buffer) {
      kept.push(bytes);
      size += bytes.length;
      voiced ||= isVoice(muLawDecode(bytes));
      trim(voiced ? max : BEFORE_VOICE_BYTES);
    },
    clear() {
      kept = [];
      size = 0;
      voiced = false;
    },
    all: (): readonly Buffer[] => kept,
  };
}

/**
 * Speech for one call: listens with `stt`, and speaks as `voice` does. A listener that fails is opened again, and
 * hears again what was said since the last finished phrase; only when that does not help either does the call end
 * (PANT-4160).
 */
export function adapterListening(stt: SttAdapter, voice: Omit<Speech, 'listen'>, log?: VoiceLog): Speech {
  const encoding = stt.encodings.includes('mulaw') ? 'mulaw' : 'pcm16';
  // An adapter may count what it holds as 16-bit samples; half of that leaves room for what is said meanwhile.
  const replayed = Math.max(LINE_RATE / 10, Math.floor(stt.maxBufferedBytes / (encoding === 'mulaw' ? 2 : 4)));
  return {
    ...voice,
    listen(receive, fail) {
      let open = true;
      let controller = new AbortController();
      let stream: ReturnType<SttAdapter['listen']> | undefined;
      let waiting: ReturnType<typeof setTimeout> | undefined;
      let inARow = 0;
      let failures = 0;
      let since = 0;
      /** What a failure of the listener that hears now does. */
      let failing: (kind: SttErrorKind) => void = () => {};
      const sound = unwritten(replayed);
      const over = () => {
        open = false;
        clearTimeout(waiting);
        controller.abort();
      };
      const failOnce = (kind: SttErrorKind, attempt: number) => {
        if (!open) return;
        over();
        log?.warn({ adapterId: stt.id, kind, attempt }, 'Plivo call speech-to-text adapter failed');
        fail();
      };
      const attend = () => {
        controller = new AbortController();
        const { signal } = controller;
        const attempt = inARow;
        since = performance.now();
        /** A listener that was given up says nothing more. */
        const current = () => open && !signal.aborted;
        failing = (kind) => {
          if (!current()) return;
          if (performance.now() - since >= WORKED_MS) inARow = 0;
          if (!PASSING.has(kind) || inARow >= LISTEN_AGAIN || ++failures > LISTEN_FAILURES_MAX)
            return failOnce(kind, attempt);
          controller.abort();
          stream = undefined;
          const wait = LISTEN_AGAIN_MS[inARow++] ?? 0;
          log?.warn({ adapterId: stt.id, kind, attempt: inARow }, 'Plivo call speech-to-text adapter opened again');
          waiting = setTimeout(attend, wait);
        };
        const failed = failing;
        try {
          const ears = stt.listen({
            encoding,
            sampleRate: LINE_RATE,
            signal,
            onPhrase(phrase) {
              if (!current()) return;
              if (phrase.text.length > PHRASE_MAX_CHARS) return failOnce('invalid_output', attempt);
              if (!(phrase.final ? phrase.text.trim() : phrase.text)) return;
              inARow = 0;
              if (phrase.final) sound.clear();
              receive(phrase.text, phrase.final, phrase.quiet === true);
            },
            onError: (error) => failed(kindOf(error)),
          });
          if (!current()) return ears.close();
          stream = ears;
          for (const bytes of sound.all()) hear(bytes);
        } catch (error) {
          // Refused before it heard anything: the bridge is still being built, so say so on the next turn.
          queueMicrotask(() => failOnce(kindOf(error), attempt));
        }
      };
      const hear = (bytes: Buffer) => {
        try {
          stream?.audio(encoding === 'mulaw' ? bytes : linearOf(bytes));
        } catch (error) {
          failing(kindOf(error));
        }
      };
      attend();
      return {
        audio(bytes) {
          if (!open) return;
          sound.add(bytes);
          hear(bytes);
        },
        close() {
          if (!open) return;
          const last = stream;
          over();
          last?.close();
        },
      };
    },
  };
}
