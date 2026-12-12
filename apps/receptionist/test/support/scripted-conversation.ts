// A `LiveConversation` over a scripted fake model, with a fake clock and
// timers (s1-carrier-speech-runtime). Unlike the stub host it keeps the
// history each model call saw and every `Turn` as given, so tests can check
// origins and what an interrupt left in the history. Test-only.

import { fileURLToPath } from 'node:url';
import type { ConversationOutcome, GuardVerdict, HistoryMessage, ReplyEvent, Turn } from '@cardea/conversation';
import type { RelayTimers } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import {
  type ConvoScript,
  runScriptedConversation as runScripted,
  type ScriptedRunOverrides,
  type ScriptedRunResult,
} from '../../src/channels/scripted.js';
import type { CallOutcome, EndHow, LiveConversation } from '../../src/contracts/index.js';
import { baseConfig } from '../screening/fixtures.js';

/** What the fake model answers for one call: a line to say, and optionally an outcome that ends the conversation. */
export interface ModelAnswer {
  say: string;
  outcome?: ConversationOutcome;
}

/** The fake model: gets the history and the turn's signal; may wait (for an interrupt test). */
export type FakeModel = (history: readonly HistoryMessage[], signal: AbortSignal) => ModelAnswer | Promise<ModelAnswer>;

export interface ScriptedConversation extends LiveConversation {
  readonly turns: Turn[];
  /** The history each model call saw, in call order. */
  readonly modelCalls: HistoryMessage[][];
  readonly interrupted: string[];
  readonly finished: EndHow[];
  /** Makes every later `tick()` return this verdict. */
  setTick(verdict: GuardVerdict | undefined): void;
  /** Ends the conversation from the engine side, as the monitor would. */
  kill(outcome: ConversationOutcome): void;
}

/** A model that says the scripted lines in order, then ends with `outcome` after the last one if given. */
export function scriptedModel(lines: readonly string[], outcome?: ConversationOutcome): FakeModel {
  let next = 0;
  return () => {
    const say = lines[Math.min(next, lines.length - 1)] ?? '';
    next++;
    return next >= lines.length && outcome ? { say, outcome } : { say };
  };
}

export function createScriptedConversation(model: FakeModel, sessionId = 'conv-1'): ScriptedConversation {
  const abort = new AbortController();
  const history: HistoryMessage[] = [];
  const turns: Turn[] = [];
  const modelCalls: HistoryMessage[][] = [];
  const interrupted: string[] = [];
  const finished: EndHow[] = [];
  let tickVerdict: GuardVerdict | undefined;
  let outcome: ConversationOutcome | undefined;

  const textOf = (turn: Turn): string =>
    turn.parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join('');

  return {
    sessionId,
    signal: abort.signal,
    turns,
    modelCalls,
    interrupted,
    finished,
    async *handler(turn, signal): AsyncIterable<ReplyEvent> {
      turns.push(turn);
      history.push({ role: 'party', text: textOf(turn) });
      modelCalls.push(history.map((m) => ({ ...m })));
      const answer = await model(history, signal);
      if (signal.aborted) return;
      history.push({ role: 'assistant', text: answer.say });
      yield {
        type: 'reply',
        reply: { sessionId, parts: [{ type: 'text', text: answer.say, origin: 'system_notice' }] },
      };
      if (answer.outcome) {
        outcome = answer.outcome;
        yield { type: 'end', sessionId, reason: `action:${outcome.action.type}` };
        abort.abort();
      }
    },
    tick: () => tickVerdict,
    outcome: () => outcome,
    async finish(how): Promise<CallOutcome> {
      finished.push(how);
      abort.abort();
      return { kind: 'ended', why: 'completed' } as CallOutcome;
    },
    noteInterrupted(heardText) {
      interrupted.push(heardText);
      for (let i = history.length - 1; i >= 0; i--) {
        const message = history[i] as HistoryMessage;
        if (message.role === 'assistant') {
          history[i] = { role: 'assistant', text: heardText };
          return;
        }
      }
    },
    setTick(verdict) {
      tickVerdict = verdict;
    },
    kill(o) {
      outcome = o;
      abort.abort();
    },
  };
}

/** A fake clock with interval timers that fire only when `elapse` moves time. */
export function fakeClock(start = 1_000_000): {
  clock: { now(): number };
  timers: RelayTimers;
  elapse(ms: number): void;
  activeTimers(): number;
} {
  let now = start;
  let nextId = 1;
  const intervals = new Map<number, { fn: () => void; every: number; due: number }>();
  return {
    clock: { now: () => now },
    timers: {
      setInterval(fn, ms) {
        const id = nextId++;
        intervals.set(id, { fn, every: ms, due: now + ms });
        return id;
      },
      clearInterval(handle) {
        intervals.delete(handle as number);
      },
    },
    elapse(ms) {
      const end = now + ms;
      for (;;) {
        let soonest: { id: number; due: number } | undefined;
        for (const [id, t] of intervals)
          if (t.due <= end && (!soonest || t.due < soonest.due)) soonest = { id, due: t.due };
        if (!soonest) break;
        const timer = intervals.get(soonest.id);
        if (!timer) break;
        now = timer.due;
        timer.due += timer.every;
        timer.fn();
      }
      now = end;
    },
    activeTimers: () => intervals.size,
  };
}

// --- Scripted conversation fixtures (s1-console-channel) ---------------------
// `runScriptedConversation` replays a `*.convo.yaml` fixture through the real
// host, engine, gate and console channel with a fake model and a fixed clock.
// Without a config it uses the shared screening fixture (Example Studio, one
// target `studio-desk` with a fictional number).

/** The path of a fixture in test/fixtures/conversations/. */
export function conversationFixture(name: string): string {
  return fileURLToPath(new URL(`../fixtures/conversations/${name}`, import.meta.url));
}

export function runScriptedConversation(
  file: string | ConvoScript,
  overrides: Partial<ScriptedRunOverrides> = {},
): Promise<ScriptedRunResult> {
  return runScripted(file, { ...overrides, config: overrides.config ?? baseConfig() });
}
