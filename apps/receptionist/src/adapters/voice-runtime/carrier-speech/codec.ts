// The carrier-run speech message codec (s1-carrier-speech-runtime): the JSON
// messages of the carrier's text-turn WebSocket (Twilio ConversationRelay).
// Checked against https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
// on 2026-12-12. Inbound objects are not strict: the carrier adds fields over
// time, and an extra field must not drop a caller's turn. Everything inbound
// is caller or carrier data, never an instruction.
import { z } from 'zod';

/** The largest inbound message accepted, in bytes of UTF-8. */
export const MAX_INBOUND_BYTES = 4096;

const SetupSchema = z.object({
  type: z.literal('setup'),
  sessionId: z.string().min(1).max(128),
  callSid: z.string().min(1).max(128),
  from: z.string().max(64).optional(),
  to: z.string().max(64).optional(),
  direction: z.string().max(32).optional(),
  customParameters: z.record(z.string(), z.string().max(256)).optional(),
});

const PromptSchema = z.object({
  type: z.literal('prompt'),
  voicePrompt: z.string(),
  lang: z.string().max(35).optional(),
  last: z.boolean(),
  /**
   * With `last: false`: the caller went quiet and these are the words so far, while the end of the turn is
   * still being decided (PANT-3435). Sent by Cardea's own listeners; a carrier that never sends it changes nothing.
   */
  quiet: z.boolean().optional(),
});

const DtmfSchema = z.object({
  type: z.literal('dtmf'),
  digit: z.string().regex(/^[0-9*#A-Da-dw]$/),
});

const InterruptSchema = z.object({
  type: z.literal('interrupt'),
  utteranceUntilInterrupt: z.string(),
  durationUntilInterruptMs: z.number().int().nonnegative().optional(),
});

const ErrorSchema = z.object({
  type: z.literal('error'),
  description: z.string().max(1024),
});

/** Sent when the app subscribes to configuration events; parsed so it is not logged as unknown, then ignored. */
const InfoSchema = z.object({
  type: z.literal('info'),
  name: z.string().max(64),
});

/** Cardea's own bridges say that something can be heard on the line, words or not (PANT-4143). */
const SoundSchema = z.object({ type: z.literal('sound') });

export const InboundSchema = z.discriminatedUnion('type', [
  SetupSchema,
  PromptSchema,
  DtmfSchema,
  InterruptSchema,
  ErrorSchema,
  InfoSchema,
  SoundSchema,
]);

export type InboundMessage = z.infer<typeof InboundSchema>;
export type SetupMessage = z.infer<typeof SetupSchema>;

const KNOWN_TYPES: ReadonlySet<string> = new Set(['setup', 'prompt', 'dtmf', 'interrupt', 'error', 'info', 'sound']);

/** What decoding one inbound frame gave. Never throws. */
export type Decoded =
  | { ok: true; message: InboundMessage }
  | { ok: false; reason: 'too_large' | 'malformed' | 'invalid' }
  | { ok: false; reason: 'unknown_type'; messageType: string };

/** Decodes one inbound text frame. Oversized, malformed and invalid frames are rejected; unknown types are reported by type. */
export function decodeInbound(text: string): Decoded {
  if (typeof text !== 'string') return { ok: false, reason: 'malformed' };
  // A UTF-8 byte is at least one UTF-16 unit's worth, so this cheap check runs first.
  if (text.length > MAX_INBOUND_BYTES || Buffer.byteLength(text, 'utf8') > MAX_INBOUND_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'malformed' };
  const type = (raw as { type?: unknown }).type;
  if (typeof type !== 'string') return { ok: false, reason: 'malformed' };
  if (!KNOWN_TYPES.has(type)) return { ok: false, reason: 'unknown_type', messageType: type.slice(0, 64) };
  const parsed = InboundSchema.safeParse(raw);
  return parsed.success ? { ok: true, message: parsed.data } : { ok: false, reason: 'invalid' };
}

/** Builds an outbound `text` message: one token of speech; `last` closes the talk cycle. */
export function textMessage(token: string, opts: { last: boolean; interruptible?: boolean }): string {
  const message: { type: 'text'; token: string; last: boolean; interruptible?: boolean } = {
    type: 'text',
    token,
    last: opts.last,
  };
  if (opts.interruptible !== undefined) message.interruptible = opts.interruptible;
  return JSON.stringify(message);
}

/**
 * What the session hands back to the carrier on `end`. The carrier posts it
 * to the channel's action URL, where core resolves `targetId` to a number
 * from the operator's settings: it is an id, never a number (D42).
 */
export const HandoffDataSchema = z.strictObject({
  v: z.literal(1),
  kind: z.enum(['forward', 'message', 'end']),
  targetId: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
});
export type HandoffData = z.infer<typeof HandoffDataSchema>;

/** Builds an outbound `end` message; the handoff data is validated and sent as a JSON string. */
export function endMessage(handoff: HandoffData): string {
  const data = HandoffDataSchema.parse(handoff);
  return JSON.stringify({ type: 'end', handoffData: JSON.stringify(data) });
}
