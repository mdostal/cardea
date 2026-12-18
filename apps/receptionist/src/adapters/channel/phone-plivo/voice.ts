// A Plivo call spoken by the receptionist's own text-to-speech adapter (PANT-2785, D16-D19): replies
// go to the `tts` capability (with a character's voice when one is installed) as WAV, and reach the
// line as 8 kHz mu-law. Listening stays with the channel's speech recogniser. A failed adapter does
// not leave the caller in silence: the rest of the call is spoken by the channel's own voice.
import { type TtsAdapter, TtsError } from '@cardea/conversation';
import { wavToLine } from '../../../speech/telephone-audio.js';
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

/**
 * Speech for one call: listens with `channel` and speaks with `tts`. The first failure that is not a
 * cancel switches the rest of the call to `channel`'s own voice and is logged by kind only.
 */
export function adapterSpeech(tts: TtsAdapter, channel: Speech, log?: VoiceLog): Speech {
  let fallen = false;
  return {
    greets: true,
    listen: (receive, fail) => channel.listen(receive, fail),
    parts: (text) => spokenParts(text, Math.max(SHORT_PART, tts.maxChars)),
    async speak(text, signal) {
      if (!fallen) {
        try {
          const { audio } = await tts.speak({ text, format: 'wav', timeoutMs: PART_TIMEOUT_MS, signal });
          return wavToLine(audio);
        } catch (error) {
          if (signal.aborted || (error instanceof TtsError && error.kind === 'cancelled')) throw error;
          fallen = true;
          log?.warn(
            { adapterId: tts.id, kind: error instanceof TtsError ? error.kind : 'invalid_output' },
            'Plivo call speech adapter failed; the channel voice speaks the rest of the call',
          );
        }
      }
      return channel.speak(text, signal);
    },
  };
}
