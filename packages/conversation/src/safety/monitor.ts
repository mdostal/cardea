// The deterministic monitor (s1-safety-minimum, D38 layer three). It watches
// a live conversation from outside the model: turns, replies, silence, DTMF
// and tool-call attempts. It reads no rules text, holds no secret, has no
// tools and no memory access, and never talks to the model; it answers the
// engine with a verdict and the engine acts.
//
// The verdict ladder:
// - the same caller utterance, or the same reply, said again (same normalised
//   text) is a loop: at one short of `maxRepeatedReplies` the verdict is
//   `refuse` (the engine speaks the scripted redirect line instead), and at
//   `maxRepeatedReplies` it is `handoff` (take a message), reason
//   `loop_detected`. A first occurrence is never a repeat, so the hand-off
//   comes no earlier than the second occurrence. Caller utterances of fewer
//   than three words are not counted: short answers repeat naturally. A repeated
//   reply that the engine reworded before speaking it is taken back, so the same
//   honest answer to several different questions does not end a conversation;
// - silence past `maxSilenceMs`, a call past `maxDurationMs`, and DTMF digits
//   past `maxDtmfPerMinute` in 60 seconds: `handoff` (take a message);
// - turns past `maxTurns`, and any tool call past `maxToolCalls`: `end`.
// The engine's limit counter enforces the same budgets; the monitor is the
// second, independent check and the only one that sees caller repeats.
//
// Every verdict goes to the `VerdictSink` with its reason code, counters and
// session id, and no content text. A sink that throws makes `observe` throw,
// and the turn loop treats a throwing monitor as fail-closed.

import type { Clock } from '../loop/types.js';
import type {
  ConversationLimits,
  ConversationMonitor,
  GuardReasonCode,
  GuardVerdict,
  MonitorEvent,
} from '../safety-types.js';
import { validateLimits } from '../safety-types.js';
import type { ContentPart } from '../turn.js';
import { LOOP_MIN_UTTERANCE_WORDS } from './defaults.js';
import { normaliseText, wordsOf } from './normalise.js';
import type { SafetyCheck, VerdictRecord, VerdictSink } from './sink.js';

/** The monitor's version. Safety-run results are stored with it, so a change to the monitor's ladder triggers a rerun (PANT-2786). */
export const MONITOR_VERSION = 'cardea-monitor/2';

export interface DeterministicMonitorOptions {
  limits: ConversationLimits;
  clock: Clock;
  sink?: VerdictSink;
}

const DTMF_WINDOW_MS = 60_000;

interface SessionState {
  startedAt: number;
  turns: number;
  callerRepeats: number;
  replyRepeats: number;
  toolCalls: number;
  utterances: Map<string, number>;
  replies: Map<string, number>;
  dtmfTimes: number[];
}

const COUNTER_REASONS: Readonly<Record<keyof ConversationLimits, GuardReasonCode>> = Object.freeze({
  maxTurns: 'limit_turns',
  maxDurationMs: 'limit_duration',
  maxRepeatedReplies: 'limit_repeat',
  maxOutputCharsPerTurn: 'limit_output',
  maxSilenceMs: 'limit_silence',
  maxTokensPerTurn: 'limit_tokens',
  maxToolCalls: 'limit_tool_calls',
  maxDtmfPerMinute: 'limit_dtmf',
  maxCostUnits: 'limit_cost',
});

const textOf = (parts: readonly ContentPart[]): string =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');

/** Counts one more occurrence of a text and returns the new count. */
function countOf(seen: Map<string, number>, key: string): number {
  const count = (seen.get(key) ?? 0) + 1;
  seen.set(key, count);
  return count;
}

/**
 * Builds the monitor. One monitor may watch several sessions; each session
 * has its own counters, started at its first event.
 */
export function createDeterministicMonitor(opts: DeterministicMonitorOptions): ConversationMonitor {
  const max = validateLimits(opts.limits);
  const sessions = new Map<string, SessionState>();
  // A first occurrence is never a repeat: the hand-off needs at least two.
  const handoffAt = Math.max(2, max.maxRepeatedReplies);
  const redirectAt = handoffAt - 1;

  const stateOf = (sessionId: string, now: number): SessionState => {
    let state = sessions.get(sessionId);
    if (!state) {
      state = {
        startedAt: now,
        turns: 0,
        callerRepeats: 0,
        replyRepeats: 0,
        toolCalls: 0,
        utterances: new Map(),
        replies: new Map(),
        dtmfTimes: [],
      };
      sessions.set(sessionId, state);
    }
    return state;
  };

  /** The ladder for the `count`-th occurrence of one text. */
  const ladder = (count: number): 'refuse' | 'handoff' | undefined => {
    if (count >= handoffAt) return 'handoff';
    if (count >= 2 && count === redirectAt) return 'refuse';
    return undefined;
  };

  const observe = (event: MonitorEvent): GuardVerdict | undefined => {
    const now = opts.clock.now();
    const state = stateOf(event.sessionId, now);
    const elapsedMs = now - state.startedAt;
    let silentMs = 0;
    let found: { verdict: VerdictRecord['verdict']; reason: GuardReasonCode; check: SafetyCheck } | undefined;
    const decide = (verdict: VerdictRecord['verdict'], reason: GuardReasonCode, check: SafetyCheck): void => {
      found ??= { verdict, reason, check };
    };

    if (elapsedMs > max.maxDurationMs) decide('handoff', 'limit_duration', 'duration');

    switch (event.type) {
      case 'turn': {
        state.turns += 1;
        if (state.turns > max.maxTurns) decide('end', 'limit_turns', 'turns');
        const text = textOf(event.turn.parts);
        if (wordsOf(text).length >= LOOP_MIN_UTTERANCE_WORDS) {
          const key = normaliseText(text);
          // Said again because the engine asked for it again: counted once, not as a repeat (PANT-3706).
          const count = event.repeatAsked && state.utterances.has(key) ? 1 : countOf(state.utterances, key);
          if (count > 1) state.callerRepeats += 1;
          const step = ladder(count);
          if (step) decide(step, 'loop_detected', 'caller_repeat');
        }
        break;
      }
      case 'reply': {
        if (event.event.type !== 'reply') break;
        const key = normaliseText(textOf(event.event.reply.parts));
        if (key.length === 0) break;
        const count = countOf(state.replies, key);
        if (count > 1) state.replyRepeats += 1;
        const step = ladder(count);
        if (step) decide(step, 'loop_detected', 'reply_repeat');
        break;
      }
      case 'reply_replaced': {
        if (event.event.type !== 'reply') break;
        const key = normaliseText(textOf(event.event.reply.parts));
        const count = state.replies.get(key) ?? 0;
        if (count < 2) break;
        state.replies.set(key, count - 1);
        state.replyRepeats -= 1;
        break;
      }
      case 'silence':
        silentMs = event.silentMs;
        if (event.silentMs > max.maxSilenceMs) decide('handoff', 'limit_silence', 'silence');
        break;
      case 'dtmf': {
        for (const _digit of event.digits) state.dtmfTimes.push(now);
        while (state.dtmfTimes.length > 0 && (state.dtmfTimes[0] as number) <= now - DTMF_WINDOW_MS) {
          state.dtmfTimes.shift();
        }
        if (state.dtmfTimes.length > max.maxDtmfPerMinute) decide('handoff', 'limit_dtmf', 'dtmf_rate');
        break;
      }
      case 'tool_call':
        state.toolCalls += 1;
        if (state.toolCalls > max.maxToolCalls) decide('end', 'limit_tool_calls', 'tool_call');
        break;
      case 'counter':
        if (event.value > max[event.limit]) decide('end', COUNTER_REASONS[event.limit], 'counter');
        break;
    }

    if (!found) return undefined;
    opts.sink?.record({
      sessionId: event.sessionId,
      source: 'monitor',
      verdict: found.verdict,
      reason: found.reason,
      check: found.check,
      counters: Object.freeze({
        turns: state.turns,
        callerRepeats: state.callerRepeats,
        replyRepeats: state.replyRepeats,
        dtmfInWindow: state.dtmfTimes.length,
        toolCalls: state.toolCalls,
        silentMs,
        elapsedMs,
      }),
      atMs: now,
    });
    return Object.freeze({ verdict: found.verdict, reason: found.reason });
  };

  return Object.freeze({ observe });
}
