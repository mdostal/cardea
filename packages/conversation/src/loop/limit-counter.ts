// The engine's limit counter (D38 layer two, B4.30). Every limit in
// `ConversationLimits` is enforced here, in code outside the model. A limit is
// breached when its value goes past the configured maximum; the counter then
// answers with an `end` verdict carrying the limit's reason code.
//
// Counting rules (s1-engine-turn-loop design decisions):
// - turns: every turn handed to the engine counts, before the model is called;
// - duration: milliseconds since the conversation started, on the injected clock;
// - repeats: a reply repeats when its normalised text (lower case, letters and
//   digits only, single spaces) was already spoken in this conversation; the
//   counter is the number of such repeats, so two replies alternating in a
//   loop are caught as well as one reply said again. A repeat that was reworded
//   before it was spoken is taken back: nobody heard it;
// - output characters: the length of one reply after the guard;
// - silence: milliseconds since the last turn or reply, checked through `tick`;
// - tokens: the model's output tokens for one turn (the request asks for at
//   most `maxTokensPerTurn`; this catches an adapter that ignores it);
// - tool calls: always zero, because no request carries a tool field;
// - DTMF: digits received in the last 60,000 ms;
// - cost units: input tokens plus four times output tokens, summed over the
//   conversation. A cheap, monotonic proxy until the cost study (D40).
import type { ConversationLimits, GuardReasonCode, GuardVerdict, LimitCounter, LimitEvent } from '../safety-types.js';
import { validateLimits } from '../safety-types.js';

const DTMF_WINDOW_MS = 60_000;

/** Cost units for one model call: input tokens plus four times output tokens (D40 proxy). */
export function costUnits(usage: { inputTokens: number; outputTokens: number }): number {
  return usage.inputTokens + 4 * usage.outputTokens;
}

/** The comparison form of a reply for repeat counting. */
export function normaliseReply(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** What the counter has seen so far. */
export interface LimitTotals {
  turns: number;
  repeats: number;
  toolCalls: number;
  costUnits: number;
}

/** The engine's `LimitCounter`, with read access to its totals. */
export interface EngineLimitCounter extends LimitCounter {
  totals(): Readonly<LimitTotals>;
}

const breach = (reason: GuardReasonCode): GuardVerdict => Object.freeze({ verdict: 'end', reason });

/**
 * Builds the limit counter for one conversation. The limits are validated
 * (finite, non-negative) and frozen; a counter never reads them again from
 * the caller.
 */
export function createLimitCounter(limits: ConversationLimits): EngineLimitCounter {
  const max = validateLimits(limits);
  const spoken = new Set<string>();
  const dtmfTimes: number[] = [];
  const totals: LimitTotals = { turns: 0, repeats: 0, toolCalls: 0, costUnits: 0 };

  const note = (event: LimitEvent): GuardVerdict | undefined => {
    switch (event.type) {
      case 'turn':
        totals.turns += 1;
        return totals.turns > max.maxTurns ? breach('limit_turns') : undefined;
      case 'elapsed':
        return event.ms > max.maxDurationMs ? breach('limit_duration') : undefined;
      case 'reply': {
        if (event.text.length > max.maxOutputCharsPerTurn) return breach('limit_output');
        const key = normaliseReply(event.text);
        if (spoken.has(key)) totals.repeats += 1;
        else spoken.add(key);
        return totals.repeats > max.maxRepeatedReplies ? breach('limit_repeat') : undefined;
      }
      case 'reply_replaced':
        // The text was spoken once before; only the repeat that nobody heard is taken back.
        if (spoken.has(normaliseReply(event.text)) && totals.repeats > 0) totals.repeats -= 1;
        return undefined;
      case 'silence':
        return event.ms > max.maxSilenceMs ? breach('limit_silence') : undefined;
      case 'tokens':
        return event.count > max.maxTokensPerTurn ? breach('limit_tokens') : undefined;
      case 'tool_call':
        totals.toolCalls += 1;
        return totals.toolCalls > max.maxToolCalls ? breach('limit_tool_calls') : undefined;
      case 'dtmf': {
        dtmfTimes.push(event.atMs);
        while (dtmfTimes.length > 0 && (dtmfTimes[0] as number) <= event.atMs - DTMF_WINDOW_MS) dtmfTimes.shift();
        return dtmfTimes.length > max.maxDtmfPerMinute ? breach('limit_dtmf') : undefined;
      }
      case 'cost':
        totals.costUnits += event.units;
        return totals.costUnits > max.maxCostUnits ? breach('limit_cost') : undefined;
    }
  };

  return Object.freeze({ note, totals: () => Object.freeze({ ...totals }) });
}
