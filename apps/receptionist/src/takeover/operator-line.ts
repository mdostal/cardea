// The reduced check on a line the operator puts into a live call (ui-takeover-ops). The operator is
// trusted, but the line is spoken to the caller and kept with the call, so it is bounded like any
// text that leaves Cardea: control and bidirectional characters are stripped, it holds at most 500
// characters, and a line that holds or looks like a credential is refused. The refusals are fixed
// text and never repeat the line.
import type { Clock } from '@cardea/conversation';

export const OPERATOR_LINE_MAX = 500;
/** At most one operator line per call in this time. */
export const OPERATOR_LINE_INTERVAL_MS = 2_000;

export const OPERATOR_LINE_REFUSALS = Object.freeze({
  empty: 'the line is empty.',
  too_long: `the line is longer than ${OPERATOR_LINE_MAX} characters.`,
  secret_like: 'the line looks like it holds a key, a token or a password, so it was not spoken.',
  too_fast: `one line every ${OPERATOR_LINE_INTERVAL_MS / 1000} seconds at most; try again in a moment.`,
});
export type OperatorLineRefusal = keyof typeof OPERATOR_LINE_REFUSALS;

// C0 and C1 controls, newlines and tabs included, since a line is one line; and the Unicode
// bidirectional marks, embeddings, overrides and isolates.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const STRIPPED = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text shaped like a credential: a provider key prefix, a carrier account id, a private key block, a
 * bearer header, or an unbroken run of 32 or more token characters (a stored token has 43). Words
 * and sentences do not match.
 */
export const SECRET_PATTERN =
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\bAC[0-9a-f]{32}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bbearer\s+[A-Za-z0-9._~+/-]{16,}|[A-Za-z0-9_+/=-]{32,}/i;

/** Values shorter than this are too common in speech to compare a line with. */
const MIN_HELD_SECRET = 6;

export type OperatorLineCheck = { ok: true; text: string } | { ok: false; refusal: OperatorLineRefusal };

/** Cleans and checks one line. `secrets` are the values the receptionist holds; a line with one in it is refused. */
export function checkOperatorLine(raw: string, secrets: readonly string[] = []): OperatorLineCheck {
  const text = raw.replace(STRIPPED, ' ').replace(/ {2,}/g, ' ').trim();
  if (text === '') return { ok: false, refusal: 'empty' };
  if (Array.from(text).length > OPERATOR_LINE_MAX) return { ok: false, refusal: 'too_long' };
  const held = secrets.some((secret) => secret.length >= MIN_HELD_SECRET && text.includes(secret));
  if (held || SECRET_PATTERN.test(text)) return { ok: false, refusal: 'secret_like' };
  return { ok: true, text };
}

/** The per-call line rate: `take` says whether a line may go out now and counts it when it may. */
export function lineRate(clock: Clock, intervalMs = OPERATOR_LINE_INTERVAL_MS): { take(): boolean } {
  let last: number | undefined;
  return {
    take() {
      const now = clock.now();
      if (last !== undefined && now - last < intervalMs) return false;
      last = now;
      return true;
    },
  };
}
