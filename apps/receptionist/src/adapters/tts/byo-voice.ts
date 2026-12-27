// What the bring-your-own-voice adapters share (PANT-3533): the line every voice step says before it is
// saved about which channels speak with the chosen voice and which use another, the open voice and model
// fields, and the doctor of a key.
import type { DoctorContext, DoctorFinding } from '@cardea/conversation';
import { z } from 'zod';

/**
 * Said in the voice step of every `tts` adapter, before anything is saved. The channels that read the
 * receptionist's `tts` choice speak with it; three set-ups have a voice of their own instead.
 */
export const WHERE_THIS_VOICE_SPEAKS = [
  'This voice speaks on phone lines whose carrier streams the call audio (Plivo, Telnyx, SignalWire, Bandwidth,',
  'Sinch), in meetings, on the browser talk page and in voice samples.',
  'It does not speak where the set-up has a voice of its own: Twilio calls use Twilio’s speech, a LiveKit voice',
  'runtime uses its own speech settings, and Gemini Live speaks with its own voice and uses this one only for',
  'its fixed lines. If a reply cannot be spoken on a Plivo call, the line’s Deepgram voice says it and the log',
  'says so.',
].join('\n');

/** One line, no control characters: a model or voice id typed by the operator. */
const SINGLE_LINE_ID = /^[^\p{Cc}]+$/u;

/** An id the provider takes, typed freely; a voice that is in no list is fine. */
export const openId = (what: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${what} must not be empty`)
    .max(max, `${what} must be at most ${max} characters`)
    .regex(SINGLE_LINE_ID, `${what} must be a single line`);

/** The speaking style a character may set; only providers that take one use it. */
export const instructionsField = z.string().trim().min(1).max(400).optional();

/** The doctor of an adapter whose key is required. */
export function keyDoctor(id: string, secret: string, provider: string) {
  return async (ctx: DoctorContext): Promise<DoctorFinding[]> => {
    if (await ctx.hasSecret(secret)) return [{ level: 'ok', message: `${id}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${id}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} tts\` and enter a ${provider} API key.`,
      },
    ];
  };
}
