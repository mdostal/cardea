// The calls Cardea places to the operator (PANT-3665, D141), held by the running service. One call at a time, a few a
// day, and only to the operator's own number: nothing here takes one. Until the right code is keyed the phone company
// is told one fixed line and nothing else.
//
// A call is written down before it is placed, so a crash never rings twice. What the phone company posts is checked
// against the one open call: its numbers, its request and the first leg that answered. A post that does not fit
// changes nothing, and one that comes twice gives the same answer.

import type { ContactRef, SecretBackend, SttAdapter, TtsAdapter } from '@cardea/conversation';
import type { CarrierSpeechRuntime } from '../adapters/voice-runtime/carrier-speech/runtime.js';
import { dayBounds, localDay, localTime } from '../brief/clock.js';
import type { ConversationHost } from '../contracts/index.js';
import type { HomePath } from '../home/resolve.js';
import { type OutgoingLine, RING_SECONDS, ringOperator } from './dial.js';
import { codeMatches, confirmNumber } from './number.js';
import {
  type AskedBy,
  type CallPurpose,
  type CallState,
  changeCall,
  changeOperatorPhone,
  countCalls,
  type FollowUp,
  type OperatorPhone,
  type OperatorUpdate,
  placeCall,
  readOperatorPhone,
  readUpdate,
  type SaidLine,
} from './store.js';

export const AGENT_CALLS_A_DAY = 2;
export const CALLS_A_DAY = 10;
export const AGENTS_FROM = '09:00';
export const AGENTS_UNTIL = '20:00';
/** How often the fixed line is said, and how many codes are taken. */
export const TRIES = 3;
/** The fixed line and its wait, three times, fit in this. */
const CODE_MS = 60_000;
const RING_MS = (RING_SECONDS + 45) * 1000;
const TALK_MS = 23 * 60_000;

/** Why a call is not placed, in fixed words. */
export class OperatorCallRefusal extends Error {
  override readonly name = 'OperatorCallRefusal';
}
const refuse = (line: string): never => {
  throw new OperatorCallRefusal(line);
};

export const REFUSED = Object.freeze({
  noNumber: 'No phone of the operator is confirmed. A signed-in person confirms it on the page, under Phone line.',
  noPending: 'Type your number and a code first.',
  noUpdate: 'There is no update to tell. An agent leaves one with operator.update.set.',
  running: 'A call to the operator is running already.',
  locked:
    'Two calls in a row ended on wrong codes. A signed-in person allows calls again on the page, under Phone line.',
  agentsOff: 'The operator does not let agents ask for a call.',
  hours: `Agents may ask for a call between ${AGENTS_FROM} and ${AGENTS_UNTIL} only.`,
  agentDay: `Agents already asked for ${AGENT_CALLS_A_DAY} calls today.`,
  day: `${CALLS_A_DAY} calls were already placed today.`,
  dial: 'The phone company did not take the call. It is not tried again by itself.',
});

/** The one line said before the code: no person, company or subject. */
export const codeLine = (assistant: string | undefined): string =>
  `Hello, this is ${assistant === undefined ? '' : `${assistant}, `}an automated assistant, with a call you asked for. Please key in your code.`;
export const CONFIRMED_LINE = 'Thank you. This phone is confirmed. Goodbye.';
export const WRONG_LINE = 'That is not the code. Goodbye.';

/** One post of the phone company about the call, already signed and read. */
export interface OperatorCallEvent {
  kind: 'answer' | 'code' | 'machine' | 'end';
  from: string;
  to: string;
  request: string;
  leg: string;
  digits: string;
}

/** What holds the talk once the code was right. */
export interface OperatorLeg {
  contact: ContactRef;
  greeting: string;
  host: ConversationHost;
  runtime: CarrierSpeechRuntime;
  stt(): Promise<SttAdapter | undefined>;
  tts(): Promise<TtsAdapter | undefined>;
  /** The talk is over, however it ended. */
  ended(): void;
}

export type OperatorCallStep =
  { do: 'ask'; line: string } | { do: 'say'; line: string } | { do: 'talk'; leg: OperatorLeg } | { do: 'hangup' };

/** The phone channel's side of the calls to the operator. */
export interface OperatorCallPort {
  event(event: OperatorCallEvent): Promise<OperatorCallStep>;
}

/** The chosen role, opened for one talk; closed when the call is over. */
export interface OpenedTalk extends Omit<OperatorLeg, 'ended'> {
  close(): Promise<void>;
}

export interface OperatorCallDeps {
  home: HomePath;
  secrets: SecretBackend;
  clock: { now(): number };
  /** The role that holds the call and the line it goes out on, or what is missing for one. */
  plan(
    phone: OperatorPhone,
  ): Promise<{ role: string; line: OutgoingLine; assistant?: string; zone: string } | { missing: string }>;
  open(
    role: string,
    talk: {
      update: OperatorUpdate;
      setAt: string;
      save(lines: readonly SaidLine[], followUps: readonly FollowUp[]): void;
    },
  ): Promise<OpenedTalk>;
  warn(error: unknown, message: string): void;
}

interface Attempt {
  id: string;
  purpose: CallPurpose;
  role: string;
  from: string;
  to: string;
  assistant: string | undefined;
  zone: string;
  request?: string;
  leg?: string;
  phase: 'ringing' | 'code' | 'talking';
  said: number;
  wrong: number;
  timer?: ReturnType<typeof setTimeout>;
  talk?: Promise<OperatorLeg>;
  close?: () => Promise<void>;
  /** The line a confirmed call ended on, for a post that comes twice. */
  answer?: OperatorCallStep;
}

export interface OperatorCalls extends OperatorCallPort {
  /** Rings the operator, or throws an `OperatorCallRefusal`; the call's id. */
  start(purpose: CallPurpose, by: AskedBy): Promise<string>;
  /** Why this call could not be placed now, in fixed words; undefined when it could. */
  why(purpose: CallPurpose, by: AskedBy): Promise<string | undefined>;
  busy(): boolean;
  /** Waits for what is still written down; nothing is rung after it. */
  close(): Promise<void>;
}

export function createOperatorCalls(deps: OperatorCallDeps): OperatorCalls {
  const { home, clock } = deps;
  let open: Attempt | undefined;
  /** Held from the first check to the call being written down: two asks at once ring once. */
  let starting = false;
  let closed = false;
  /** The last call, so that a late second post of its last key gets the same answer. */
  let last: Attempt | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const closing = new Set<Promise<void>>();
  /** What is written down of the calls, in order. */
  let written: Promise<unknown> = Promise.resolve();

  const write = (work: () => Promise<unknown>) => {
    written = written.then(work).catch((error) => deps.warn(error, 'a call to the operator was not written down'));
  };
  const until = (attempt: Attempt, ms: number, state: CallState) => {
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => over(attempt, state), ms);
    attempt.timer.unref?.();
  };
  function over(attempt: Attempt, state: CallState): void {
    if (open !== attempt) return;
    clearTimeout(attempt.timer);
    open = undefined;
    last = attempt;
    const ended_at = clock.now();
    write(() => changeCall(home, attempt.id, { state, ended_at }));
    if (attempt.close) {
      const done = attempt.close().catch((error) => deps.warn(error, 'a talk with the operator did not close'));
      closing.add(done);
      void done.then(() => closing.delete(done));
    }
  }

  async function check(purpose: CallPurpose, by: AskedBy) {
    if (closed) return refuse(REFUSED.dial);
    if (open !== undefined || starting) return refuse(REFUSED.running);
    const phone = await readOperatorPhone(home);
    if (phone.locked) return refuse(REFUSED.locked);
    const to = purpose === 'confirm' ? phone.pending : phone.number;
    if (to === null && purpose === 'status') return refuse(REFUSED.noNumber);
    if (by === 'agent' && !phone.agents) return refuse(REFUSED.agentsOff);
    if (purpose === 'status' && (await readUpdate(home)) === undefined) return refuse(REFUSED.noUpdate);
    const plan = await deps.plan(phone);
    if ('missing' in plan) return refuse(plan.missing);
    if (to === null) return refuse(REFUSED.noPending);
    const now = clock.now();
    const time = localTime(now, plan.zone);
    if (by === 'agent' && (time < AGENTS_FROM || time >= AGENTS_UNTIL)) return refuse(REFUSED.hours);
    const day = dayBounds(localDay(now, plan.zone), plan.zone);
    const placed = await countCalls(home, day.start, day.end);
    if (placed.all >= CALLS_A_DAY) return refuse(REFUSED.day);
    if (by === 'agent' && placed.agents >= AGENT_CALLS_A_DAY) return refuse(REFUSED.agentDay);
    return { ...plan, to };
  }

  /** The talk of a call whose code was right, opened once. */
  async function talkOf(attempt: Attempt): Promise<OperatorLeg> {
    const stored = await readUpdate(home);
    if (stored === undefined) throw new Error('The update is gone');
    const opened = await deps.open(attempt.role, {
      update: stored.update,
      setAt: localTime(stored.set_at, attempt.zone),
      save: (lines, follow_ups) =>
        write(() => changeCall(home, attempt.id, { lines: [...lines], follow_ups: [...follow_ups] })),
    });
    const { close, ...leg } = opened;
    attempt.close = close;
    if (open !== attempt) {
      await close();
      throw new Error('The call ended');
    }
    attempt.phase = 'talking';
    until(attempt, TALK_MS, 'done');
    const lines: SaidLine[] = [{ who: 'assistant', text: leg.greeting }];
    write(() => changeCall(home, attempt.id, { state: 'talking', lines }));
    return { ...leg, ended: () => over(attempt, 'done') };
  }

  async function right(attempt: Attempt): Promise<OperatorCallStep> {
    await changeOperatorPhone(home, { bad_calls: 0 });
    if (attempt.purpose === 'confirm') {
      await confirmNumber(home, deps.secrets, clock.now());
      attempt.answer = { do: 'say', line: CONFIRMED_LINE };
      over(attempt, 'done');
      return attempt.answer;
    }
    attempt.talk = talkOf(attempt);
    try {
      return { do: 'talk', leg: await attempt.talk };
    } catch (error) {
      deps.warn(error, 'the talk with the operator could not start');
      over(attempt, 'failed');
      return { do: 'hangup' };
    }
  }

  async function wrong(attempt: Attempt): Promise<OperatorCallStep> {
    attempt.wrong += 1;
    if (attempt.wrong < TRIES) return ask(attempt, false);
    const { bad_calls } = await readOperatorPhone(home);
    await changeOperatorPhone(home, { bad_calls: bad_calls + 1, locked: bad_calls + 1 >= 2 });
    over(attempt, 'wrong_code');
    return { do: 'say', line: WRONG_LINE };
  }

  function ask(attempt: Attempt, counts = true): OperatorCallStep {
    if (counts) attempt.said += 1;
    if (attempt.said > TRIES) {
      over(attempt, 'no_code');
      return { do: 'hangup' };
    }
    return { do: 'ask', line: codeLine(attempt.assistant) };
  }

  async function handle(event: OperatorCallEvent): Promise<OperatorCallStep> {
    const attempt = open;
    const fits = (one: Attempt) =>
      one.from === event.from &&
      one.to === event.to &&
      (one.request === undefined || event.request === '' || one.request === event.request) &&
      (one.leg === undefined || event.leg === '' || one.leg === event.leg);
    if (attempt === undefined) {
      const again = last?.answer;
      if (event.kind === 'code' && again && last?.leg === event.leg && last && fits(last)) return again;
      return { do: 'hangup' };
    }
    if (!fits(attempt)) return { do: 'hangup' };
    if (event.kind === 'machine') {
      // Only written down: it can be wrong about a call screener, and the code protects what matters.
      write(() => changeCall(home, attempt.id, { machine: true }));
      return { do: 'hangup' };
    }
    if (event.kind === 'end') {
      over(attempt, attempt.phase === 'ringing' ? 'not_answered' : attempt.phase === 'code' ? 'no_code' : 'done');
      return { do: 'hangup' };
    }
    if (event.leg === '') return { do: 'hangup' };
    if (attempt.phase === 'ringing') {
      if (event.kind !== 'answer') return { do: 'hangup' };
      attempt.leg = event.leg;
      attempt.phase = 'code';
      until(attempt, CODE_MS, 'no_code');
      const answered_at = clock.now();
      write(() => changeCall(home, attempt.id, { state: 'code', answered_at }));
      return ask(attempt);
    }
    if (event.kind === 'answer') {
      return attempt.phase === 'code' ? { do: 'ask', line: codeLine(attempt.assistant) } : { do: 'hangup' };
    }
    if (attempt.phase === 'talking') {
      return attempt.talk ? { do: 'talk', leg: await attempt.talk } : { do: 'hangup' };
    }
    if (event.digits === '') return ask(attempt);
    const good = await codeMatches(deps.secrets, attempt.purpose === 'confirm', event.digits);
    if (open !== attempt) return { do: 'hangup' };
    return good ? right(attempt) : wrong(attempt);
  }

  return {
    // One post at a time: a key sent twice is one try or one talk.
    event(event) {
      const step = queue.then(() => handle(event));
      queue = step.catch(() => undefined);
      return step;
    },
    async start(purpose, by) {
      const plan = await check(purpose, by);
      if (open !== undefined || starting) return refuse(REFUSED.running);
      starting = true;
      let attempt: Attempt;
      try {
        attempt = {
          id: await placeCall(home, purpose, by, clock.now()),
          purpose,
          role: plan.role,
          from: plan.line.number,
          to: plan.to,
          assistant: plan.assistant,
          zone: plan.zone,
          phase: 'ringing',
          said: 0,
          wrong: 0,
        };
        open = attempt;
      } finally {
        starting = false;
      }
      until(attempt, RING_MS, 'not_answered');
      try {
        attempt.request = await ringOperator(home, plan.line, purpose);
      } catch (error) {
        deps.warn(error, 'the call to the operator was not placed');
        over(attempt, 'failed');
        return refuse(REFUSED.dial);
      }
      return attempt.id;
    },
    async why(purpose, by) {
      try {
        await check(purpose, by);
        return undefined;
      } catch (error) {
        if (error instanceof OperatorCallRefusal) return error.message;
        throw error;
      }
    },
    busy: () => open !== undefined || starting,
    async close() {
      closed = true;
      if (open) over(open, open.phase === 'talking' ? 'done' : 'failed');
      await queue;
      await Promise.all(closing);
      await written;
    },
  };
}
