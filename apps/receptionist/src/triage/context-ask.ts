// The context-first ask (PANT-2946, S13.8, D62, G29). When triage routes a message to `request_context_first`,
// Cardea drafts a reply made only of the lines the operator wrote under `context_asks`, picked by why it needs
// context, followed by the fallbacks the calendar policy offers instead of a time (an async video, a screener
// call from a date). No model writes any of it, and nothing about why it asked goes out: no signal name, no
// note, no red flag, no score. The only words that are not the operator's are the screener call's date label,
// which code makes from the policy. A draft holding a figure that is in neither is refused (D62).
import { numbersInText } from '@cardea/conversation';
import type { FallbackOffer } from '../policy/slots.js';
import type { ContextAskKey, ContextAsks } from '../settings/context-asks.js';
import type { TriageDecision, TriageSignal } from './types.js';

/** The reason lines, each with the signal that picks it. Any other reason picks `general`. */
const REASON_LINES: readonly { key: ContextAskKey; signal: TriageSignal }[] = [
  { key: 'scope', signal: 'missing_scope' },
  { key: 'compensation', signal: 'missing_compensation' },
  { key: 'role', signal: 'role_mismatch' },
];

export interface ContextAsk {
  /** The draft: operator lines, one paragraph each. */
  text: string;
  /** Which lines it is made of, in order. For the operator and tests; never sent. */
  lines: readonly ContextAskKey[];
  /** The fallbacks it offers. */
  fallbacks: readonly FallbackOffer['kind'][];
}

export interface ContextAskInput {
  decision: Pick<TriageDecision, 'route' | 'signals' | 'mayDraft'>;
  asks: ContextAsks;
  /** The fallbacks of the calendar policy (`policyFallbacks`); absent when there is no policy. */
  fallbacks?: readonly FallbackOffer[];
}

/** The figures of `text` that are in none of `allowed`. */
export function extraNumbersInAsk(text: string, allowed: readonly string[]): string[] {
  const known = new Set(allowed.flatMap((line) => numbersInText(line)));
  return numbersInText(text).filter((n) => !known.has(n));
}

/**
 * The ask for a message triage routed to `request_context_first`, or undefined when there is none to draft: another
 * route, a decision that may not be drafted, or no reason line written (neither the one its signals pick nor
 * `general`). The opening and closing are added when written; a fallback is offered only when the policy has it on
 * and the operator wrote its line.
 */
export function buildContextAsk(input: ContextAskInput): ContextAsk | undefined {
  const { decision, asks } = input;
  if (decision.route !== 'request_context_first' || !decision.mayDraft) return undefined;
  const found = new Set(decision.signals.map((s) => s.signal));
  const reasons = REASON_LINES.filter(({ key, signal }) => found.has(signal) && asks[key] !== undefined).map(
    ({ key }) => key,
  );
  if (reasons.length === 0 && asks.general !== undefined) reasons.push('general');
  if (reasons.length === 0) return undefined;

  const lines: ContextAskKey[] = [];
  const paragraphs: string[] = [];
  const allowed: string[] = [];
  const add = (key: ContextAskKey, extra?: string) => {
    const words = asks[key];
    if (words === undefined) return false;
    lines.push(key);
    paragraphs.push(extra === undefined ? words : `${words} ${extra}`);
    allowed.push(words);
    if (extra !== undefined) allowed.push(extra);
    return true;
  };
  if (asks.opening !== undefined) add('opening');
  for (const key of reasons) add(key);
  const offered: FallbackOffer['kind'][] = [];
  for (const fallback of input.fallbacks ?? []) {
    if (fallback.kind === 'async_video' && add('async_video')) offered.push('async_video');
    if (fallback.kind === 'screener_call' && add('screener_call', `(${fallback.label})`)) offered.push('screener_call');
  }
  if (asks.closing !== undefined) add('closing');

  const text = paragraphs.join('\n\n');
  // Every word is the operator's or the date label, so this never fires; it is the D62 check, kept in code.
  if (extraNumbersInAsk(text, allowed).length > 0) return undefined;
  return { text, lines, fallbacks: offered };
}
