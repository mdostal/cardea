// The public side of a hosted voice agent (s28-phone-agent): the two routes a phone agent adapter serves, and
// the state one call needs between its questions and its end. It is made once per running service, so a settings
// change that makes a new adapter instance keeps the calls in progress.
//
// Fail closed: a request without a valid, recent signature, one that is not a question or an ended call, or one
// whose agent is not the agent this receptionist published, gets the fixed 404 and nothing is stored. The same
// question asked twice in one call runs once, and an ended call sent again is kept once. If a call asked a question
// but its end never came, the provider is asked for the call once, 15 minutes after the first question.
//
// No provider is named here: the adapter verifies, reads and answers.
import type { ContactRef } from '@cardea/conversation';
import { callerNumberOf } from '../contracts/caller-number.js';
import type { CallOutcome } from '../contracts/outcome.js';
import {
  PHONE_AGENT_ANSWER_TIMEOUT_MS,
  type PhoneAgentAdapter,
  type PhoneAgentCall,
  type PhoneAgentEvent,
} from '../contracts/phone-agent.js';
import type { PublicHttpHandler, PublicRequest, PublicResponse } from '../contracts/public-routes.js';
import type { HostedCalls } from '../core/receptionist-runtime.js';
import { PUBLIC_NOT_FOUND_BODY } from '../http/public.js';
import { endedCall, finishEnded, hostedCallId, hostedContact } from './ended.js';
import { answerQuestion, type HeldMessage } from './questions.js';
import type { PublishedRecord } from './store.js';

/** How long after a call's first question the provider is asked for the call, if its end has not come. */
export const FETCH_AFTER_MS = 15 * 60_000;
/** The most calls held at once; the oldest are let go (their end is still kept when it comes). */
const MAX_CALLS = 500;
/** How long a finished call is remembered, so a late re-send is answered without a database read. */
const FINISHED_KEEP_MS = 60 * 60_000;

export const NOT_FOUND: PublicResponse = Object.freeze({
  status: 404,
  headers: Object.freeze({ 'content-type': 'application/json; charset=utf-8' }),
  body: PUBLIC_NOT_FOUND_BODY,
});

const OK: PublicResponse = Object.freeze({
  status: 200,
  headers: Object.freeze({ 'content-type': 'application/json; charset=utf-8' }),
  body: '{}',
});

/** What one receptionist with a phone agent gives the routes. */
export interface PhoneAgentReceptionist {
  readonly slug: string;
  /** The adapter this receptionist chose, for example `phone_agent.<provider>`. */
  readonly adapterId: string;
  salt(): Promise<string>;
  hosted(): Promise<HostedCalls>;
  /** The agent published for this receptionist now. */
  published(): Promise<PublishedRecord | undefined>;
  /** Whether a call with this id is stored already. */
  hasCall(callId: string): Promise<boolean>;
  /** The id of the line with this number (PANT-3747); never rejects. */
  lineId?(number: string): Promise<string | undefined>;
  /** Says on the live stream that the call was kept, after it is stored; never throws. */
  announce?(call: AnnouncedCall): void;
  /** Reports a fault without any request content. */
  fault?(what: string): void;
}

export interface AnnouncedCall {
  readonly callId: string;
  readonly contact: ContactRef;
  readonly outcome: CallOutcome;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly turns: number;
}

interface CallState {
  readonly slug: string;
  readonly providerCallId: string;
  readonly firstSeenMs: number;
  from?: string;
  message?: HeldMessage;
  readonly answers: Map<string, Promise<string>>;
  timer?: ReturnType<typeof setTimeout>;
  finishing?: Promise<void>;
  finishedAt?: number;
}

export interface PhoneAgentCallsOptions {
  now?: () => number;
  fetchAfterMs?: number;
}

export interface PhoneAgentCalls {
  /** The `ask` and `ended` handlers for one adapter instance of one receptionist. */
  handlers(
    receptionist: PhoneAgentReceptionist,
    adapter: PhoneAgentAdapter,
  ): Readonly<Record<string, PublicHttpHandler>>;
  /** Runs every due fetch now (tests) and waits for calls being finished. */
  settle(): Promise<void>;
  /** Clears every timer. */
  close(): void;
}

/** Arguments as one stable key, so the same question with the same arguments is one question. */
function stableKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableKey(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function createPhoneAgentCalls(opts: PhoneAgentCallsOptions = {}): PhoneAgentCalls {
  const now = opts.now ?? Date.now;
  const fetchAfterMs = opts.fetchAfterMs ?? FETCH_AFTER_MS;
  const calls = new Map<string, CallState>();
  const due = new Map<string, () => Promise<void>>();

  const forget = () => {
    const cutoff = now() - FINISHED_KEEP_MS;
    for (const [key, state] of calls) {
      if (state.finishedAt !== undefined && state.finishedAt < cutoff) calls.delete(key);
    }
    while (calls.size > MAX_CALLS) {
      const [oldest] = calls.keys();
      if (oldest === undefined) break;
      const state = calls.get(oldest);
      if (state?.timer) clearTimeout(state.timer);
      due.delete(oldest);
      calls.delete(oldest);
    }
  };

  const stateOf = (slug: string, adapterId: string, providerCallId: string): [string, CallState] => {
    const callId = hostedCallId(adapterId, providerCallId);
    const key = `${slug}:${callId}`;
    let state = calls.get(key);
    if (state === undefined) {
      state = { slug, providerCallId, firstSeenMs: now(), answers: new Map() };
      calls.set(key, state);
      forget();
    }
    return [key, state];
  };

  /** Verifies and reads a request; `undefined` for anything that gets the 404. */
  const accepted = async (
    receptionist: PhoneAgentReceptionist,
    adapter: PhoneAgentAdapter,
    req: PublicRequest,
  ): Promise<{ event: PhoneAgentEvent; published: PublishedRecord } | undefined> => {
    if (req.method !== 'POST' || req.rawBody === undefined) return undefined;
    const request = { headers: req.headers, rawBody: req.rawBody, nowMs: now() };
    if (!(await adapter.verify(request))) return undefined;
    const event = adapter.read(request);
    if (event === undefined) return undefined;
    const published = await receptionist.published();
    const agentId = event.kind === 'question' ? event.agentId : event.call.agentId;
    if (published === undefined || published.adapterId !== receptionist.adapterId) return undefined;
    if (published.agent.agentId !== agentId) return undefined;
    return { event, published };
  };

  /** Keeps the call once. A call that came without its end is finished from what the questions held. */
  const finish = (
    receptionist: PhoneAgentReceptionist,
    published: PublishedRecord,
    key: string,
    state: CallState,
    call: PhoneAgentCall | undefined,
  ): Promise<void> => {
    if (state.finishing) return state.finishing;
    if (state.timer) clearTimeout(state.timer);
    due.delete(key);
    const callId = hostedCallId(receptionist.adapterId, state.providerCallId);
    state.finishing = (async () => {
      if (await receptionist.hasCall(callId)) return;
      const from = call?.from ?? state.from;
      const contact = hostedContact(await receptionist.salt(), from, callId);
      const line = published.number === undefined ? undefined : await receptionist.lineId?.(published.number);
      const ended = endedCall({
        callId,
        contact,
        call,
        message: state.message,
        firstSeenMs: state.firstSeenMs,
        nowMs: now(),
      });
      const outcome = await finishEnded(await receptionist.hosted(), ended, {
        rulesHash: published.specHash,
        modelId: `${receptionist.adapterId}:hosted`,
        ends: { from: callerNumberOf(from), ...(line === undefined ? {} : { line }) },
      });
      receptionist.announce?.({
        callId,
        contact,
        outcome,
        startedAt: ended.startedAt,
        endedAt: ended.endedAt,
        turns: ended.turns.length,
      });
    })()
      .then(() => {
        state.finishedAt = now();
      })
      .catch(() => {
        // Not kept: a re-send of the end tries again.
        state.finishing = undefined;
        receptionist.fault?.('phone_agent: a call could not be kept');
      });
    return state.finishing;
  };

  /** Asks the provider for the call once, then keeps it with whatever is known. */
  const schedule = (
    receptionist: PhoneAgentReceptionist,
    adapter: PhoneAgentAdapter,
    published: PublishedRecord,
    key: string,
    state: CallState,
  ) => {
    if (state.timer !== undefined || state.finishing !== undefined) return;
    const run = async () => {
      due.delete(key);
      if (state.finishing !== undefined) return;
      let call: PhoneAgentCall | undefined;
      try {
        call = await adapter.fetchCall(state.providerCallId, AbortSignal.timeout(10_000));
      } catch {
        call = undefined;
      }
      // A call that is somebody else's agent's is not this one's transcript.
      if (call !== undefined && call.agentId !== published.agent.agentId) call = undefined;
      await finish(receptionist, published, key, state, call);
    };
    due.set(key, run);
    state.timer = setTimeout(() => void run(), fetchAfterMs);
    state.timer.unref?.();
  };

  return {
    handlers(receptionist, adapter) {
      return {
        async ask(req) {
          const ok = await accepted(receptionist, adapter, req);
          if (ok === undefined || ok.event.kind !== 'question') return NOT_FOUND;
          const { event, published } = ok;
          const [key, state] = stateOf(receptionist.slug, receptionist.adapterId, event.callId);
          if (event.from !== undefined && state.from === undefined) state.from = event.from;
          const answerKey = `${event.question}:${stableKey(event.args)}`;
          let answer = state.answers.get(answerKey);
          if (answer === undefined) {
            const callId = hostedCallId(receptionist.adapterId, event.callId);
            answer = (async () => {
              const contact = hostedContact(await receptionist.salt(), state.from, callId);
              return answerQuestion(event.question, event.args, {
                hosted: await receptionist.hosted(),
                contact,
                signal: AbortSignal.timeout(PHONE_AGENT_ANSWER_TIMEOUT_MS),
                holdMessage(fields) {
                  state.message = { ...state.message, ...fields };
                },
              });
            })();
            state.answers.set(answerKey, answer);
          }
          const text = await answer;
          schedule(receptionist, adapter, published, key, state);
          return adapter.answer(text);
        },
        async ended(req) {
          const ok = await accepted(receptionist, adapter, req);
          if (ok === undefined || ok.event.kind !== 'ended') return NOT_FOUND;
          const { event, published } = ok;
          const [key, state] = stateOf(receptionist.slug, receptionist.adapterId, event.call.callId);
          await finish(receptionist, published, key, state, event.call);
          return OK;
        },
      };
    },
    async settle() {
      await Promise.all([...due.values()].map((run) => run()));
      await Promise.all([...calls.values()].map((state) => state.finishing));
    },
    close() {
      for (const state of calls.values()) if (state.timer) clearTimeout(state.timer);
      due.clear();
    },
  };
}
