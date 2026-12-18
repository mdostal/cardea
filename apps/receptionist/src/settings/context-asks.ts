// The lines a context-first ask is built from (PANT-2946, S13.8, G29): the `context_asks` block of a
// receptionist's settings document. When triage routes a message to `request_context_first`, Cardea drafts a
// reply made only of these lines, picked by why it needs context, plus the fallbacks the calendar policy
// offers. Every word of it is the operator's: no model writes it and no figure the operator did not write can
// get in (D62). The lines are protected like `sellers.standing_offer` (D41), since a person reads each one.
// The operator's own words live in their install, never in the repo.
import { z } from 'zod';

/** The longest one line of the block may be. */
export const CONTEXT_ASK_LINE_MAX = 400;

/**
 * Each line and when it is used: `opening` and `closing` around every ask; `compensation`, `scope` and `role`
 * when the message did not say what it pays, what the work is, or the role does not match; `general` for any
 * other reason (an unverified sender, a young domain, a held lookup); `async_video` and `screener_call` offer
 * those fallbacks when the calendar policy has them on (the screener line is followed by its earliest date).
 */
export const CONTEXT_ASK_KEYS = [
  'opening',
  'compensation',
  'scope',
  'role',
  'general',
  'async_video',
  'screener_call',
  'closing',
] as const;
export type ContextAskKey = (typeof CONTEXT_ASK_KEYS)[number];

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

const line = (key: string) =>
  z
    .string()
    .min(1, `context_asks.${key} must be 1 to ${CONTEXT_ASK_LINE_MAX} characters on one line`)
    .max(CONTEXT_ASK_LINE_MAX, `context_asks.${key} must be 1 to ${CONTEXT_ASK_LINE_MAX} characters on one line`)
    .regex(SINGLE_LINE, `context_asks.${key} must be 1 to ${CONTEXT_ASK_LINE_MAX} characters on one line`);

export const contextAsksBlock = z.strictObject(
  Object.fromEntries(CONTEXT_ASK_KEYS.map((key) => [key, line(key).optional()])) as {
    [K in ContextAskKey]: z.ZodOptional<ReturnType<typeof line>>;
  },
);

export type ContextAsksBlock = z.infer<typeof contextAsksBlock>;

/** The operator's context-ask lines; a key the operator did not write is absent. */
export type ContextAsks = Readonly<Partial<Record<ContextAskKey, string>>>;

/** The context-ask lines of a document; a block that does not parse reads as none. */
export function contextAsksOf(document: object): ContextAsks {
  const parsed = contextAsksBlock.safeParse((document as { context_asks?: unknown }).context_asks ?? {});
  if (!parsed.success) return {};
  const out: Partial<Record<ContextAskKey, string>> = {};
  for (const key of CONTEXT_ASK_KEYS) {
    const value = parsed.data[key]?.trim();
    if (value) out[key] = value;
  }
  return out;
}

/** One stored line as the settings service takes it: trimmed, or '' for empty/none (clears it), else undefined. */
export function parseContextAskLine(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'none') return '';
  if (trimmed.length > CONTEXT_ASK_LINE_MAX || /[\p{Cc}]/u.test(trimmed)) return undefined;
  return trimmed;
}
