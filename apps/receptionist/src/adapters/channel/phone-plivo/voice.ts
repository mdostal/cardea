// A Plivo call spoken by the receptionist's own text-to-speech adapter (PANT-2785, D16-D19): replies
// go to the `tts` capability (with a character's voice when one is installed) as WAV, and reach the
// line as 8 kHz mu-law. Listening stays with the channel's speech recogniser. A failed adapter does
// not leave the caller in silence: the rest of the call is spoken by the channel's own voice.
import { type TtsAdapter, TtsError } from '@cardea/conversation';
import { lineFromStream, wavToLine } from '../../../speech/telephone-audio.js';
import type { Speech } from './media.js';

/** How long one part may take to synthesise, retries included; as long as the channel's own voice gets. */
export const PART_TIMEOUT_MS = 12000;

/** A part shorter than this is spoken with the next one: one more request costs more than it saves. */
const SHORT_PART = 12;

/**
 * A line as the parts it is spoken in, one sentence each, so the first can play while the next is made.
 * Parts never pass `max` characters; the words are kept as they are, in order.
 */
export function spokenParts(line: string, max: number): string[] {
  const sentences = line
    .trim()
    .split(/(?<=[.!?…。！？])\s+/u)
    .filter((part) => part !== '');
  const merged: string[] = [];
  let carry = '';
  for (const sentence of sentences) {
    carry = carry ? `${carry} ${sentence}` : sentence;
    if (carry.length >= SHORT_PART) {
      merged.push(carry);
      carry = '';
    }
  }
  if (carry) {
    if (merged.length > 0 && `${merged.at(-1)} ${carry}`.length <= max) merged.push(`${merged.pop()} ${carry}`);
    else merged.push(carry);
  }
  return merged.flatMap((part) => cut(part, max));
}

/** Cuts a part longer than `max` at the last space that fits, or at `max` when there is none. */
function cut(part: string, max: number): string[] {
  const out: string[] = [];
  let rest = part;
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const at = space > 0 ? space : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export interface VoiceLog {
  warn(obj: Record<string, unknown>, msg: string): void;
}

/** True when `tts` can speak a phone line: it gives WAV, the one format Cardea converts without a decoder. */
export const speaksOnPhone = (tts: TtsAdapter): boolean => tts.formats.includes('wav');

/** A voice that made no sound by now is asked a second time: most start in well under a second (PANT-3707). */
export const SECOND_ASK_MS = 1500;

/**
 * The pieces of `make`, asked again once when the first has not come after `SECOND_ASK_MS`. Whichever starts first is
 * heard and the other is stopped. It fails when every request made has failed.
 */
async function* soonest(
  make: (signal: AbortSignal) => AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const asked: { stop: AbortController; pieces: AsyncIterator<Uint8Array> }[] = [];
  const ask = async () => {
    const stop = new AbortController();
    const pieces = make(AbortSignal.any([signal, stop.signal]))[Symbol.asyncIterator]();
    const one = { stop, pieces };
    asked.push(one);
    return { one, first: await pieces.next() };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const first = ask();
  try {
    const second = new Promise<Awaited<ReturnType<typeof ask>>>((resolve, reject) => {
      timer = setTimeout(() => ask().then(resolve, reject), SECOND_ASK_MS);
      // A request that failed at once is for the caller's own second chance, not for this one.
      first.catch((error) => {
        if (asked.length === 1) reject(error);
      });
    });
    const { one, first: begun } = await Promise.any([first, second]).catch((error: AggregateError) => {
      throw error.errors[0];
    });
    clearTimeout(timer);
    for (const other of asked) if (other !== one) other.stop.abort();
    if (begun.done) return;
    yield begun.value;
    for (;;) {
      const next = await one.pieces.next();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    clearTimeout(timer);
    for (const { stop } of asked) stop.abort();
  }
}

/**
 * Speech for one call: listens with `channel` and speaks with `tts`. The first failure that is not a
 * cancel switches the rest of the call to `channel`'s own voice and is logged by kind only.
 */
export function adapterSpeech(tts: TtsAdapter, channel: Speech, log?: VoiceLog): Speech {
  let fallen = false;
  const failed = (error: unknown) => {
    fallen = true;
    log?.warn(
      { adapterId: tts.id, kind: error instanceof TtsError ? error.kind : 'invalid_output' },
      'Plivo call speech adapter failed; the channel voice speaks the rest of the call',
    );
  };
  const cancelled = (error: unknown, signal: AbortSignal) =>
    signal.aborted || (error instanceof TtsError && error.kind === 'cancelled');
  const speech: Speech = {
    greets: true,
    listen: (receive, fail) => channel.listen(receive, fail),
    parts: (text) => spokenParts(text, Math.max(SHORT_PART, tts.maxChars)),
    async speak(text, signal) {
      if (!fallen) {
        try {
          const { audio } = await tts.speak({ text, format: 'wav', timeoutMs: PART_TIMEOUT_MS, signal });
          return wavToLine(audio);
        } catch (error) {
          if (cancelled(error, signal)) throw error;
          failed(error);
        }
      }
      return channel.speak(text, signal);
    },
  };
  if (tts.stream === undefined) return speech;
  const made = tts.stream.bind(tts);
  return {
    ...speech,
    async *stream(text, signal) {
      if (fallen) return yield await channel.speak(text, signal);
      const line = lineFromStream();
      let heard = false;
      try {
        for await (const bytes of soonest((stop) => made({ text, timeoutMs: PART_TIMEOUT_MS, signal: stop }), signal)) {
          const ready = line.push(bytes);
          if (ready.length === 0) continue;
          heard = true;
          yield ready;
        }
        const rest = line.end();
        if (rest.length > 0) yield rest;
      } catch (error) {
        if (cancelled(error, signal)) throw error;
        // Nothing heard yet: the voice gets its usual second chance with the whole part. Words already heard are
        // not said twice.
        if (!heard) return yield await speech.speak(text, signal);
        failed(error);
      }
    },
  };
}
