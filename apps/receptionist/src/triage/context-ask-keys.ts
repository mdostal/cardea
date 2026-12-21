// The keys of the operator's context-ask lines (PANT-2946, S13.8) and their stored shape. A neutral module: the
// triage that a mail channel runs reads these, and the settings model (`settings/context-asks.ts`) validates and
// stores them, so nothing the visitor-facing side reaches imports the settings model (B5.27).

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

/** The operator's context-ask lines; a key the operator did not write is absent. */
export type ContextAsks = Readonly<Partial<Record<ContextAskKey, string>>>;
