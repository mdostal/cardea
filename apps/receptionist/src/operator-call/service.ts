// The calls Cardea places to the operator (PANT-3665, PANT-3705, D141), held by the running service. One call at a
// time, a few a day, and only to the operator's own number: nothing here takes one. Whoever picks up that phone is
// the operator: the assistant talks at once, in its own voice, and asks for no code. A call that must prove who is on
// it is another kind of call, not this one.
//
// A call is written down before it is placed, so a crash never rings twice. What the phone company posts is checked
// against the one open call: its numbers, its request and the first leg that answered. A post that does not fit
// changes nothing, and one that comes twice gives the same answer.

import { dayBounds, localDay, localTime } from '../brief/clock.js';
import type { HomePath } from '../home/resolve.js';
import { type OutgoingLine, RING_SECONDS, ringOperator } from './dial.js';
import type { OperatorCallEvent, OperatorCallPort, OperatorCallStep, OperatorLeg } from './leg.js';
import { confirmNumber, forgetNumber } from './number.js';
import {
  type AskedBy,
  type CallPurpose,
  type CallState,
  changeCall,
  countCalls,
  type OperatorPhone,
  type OperatorUpdate,
  placeCall,
  readOperatorPhone,
  readUpdate,
  type SaidLine,
  type SaidSoFar,
} from './store.js';

export const AGENT_CALLS_A_DAY = 2;
export const CALLS_A_DAY = 10;
export const AGENTS_FROM = '09:00';
export const AGENTS_UNTIL = '20:00';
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
  noPending: 'Type your number first.',
  running: 'A call to the operator is running already.',
  agentsOff: 'The operator does not let agents ask for a call.',
  hours: `Agents may ask for a call between ${AGENTS_FROM} and ${AGENTS_UNTIL} only.`,
  agentDay: `Agents already asked for ${AGENT_CALLS_A_DAY} calls today.`,
  day: `${CALLS_A_DAY} calls were already placed today.`,
  dial: 'The phone company did not take the call. It is not tried again by itself.',
});

/** The chosen role, opened for one talk; closed when the call is over. */
export interface OpenedTalk extends Omit<OperatorLeg, 'ended'> {
  close(): Promise<void>;
}

export interface OperatorCallDeps {
  home: HomePath;
  clock: { now(): number };
  /** The role that holds the call and the line it goes out on, or what is missing for one. */
  plan(phone: OperatorPhone): Promise<{ role: string; line: OutgoingLine; zone: string } | { missing: string }>;
  open(
    role: string,
    talk: {
      /** What an agent left for the call; absent, the assistant only takes along what the operator says. */
      update?: { body: OperatorUpdate; setAt: string };
      save(said: SaidSoFar): void;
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
  zone: string;
  request?: string;
  leg?: string;
  phase: 'ringing' | 'talking';
  machine: boolean;
  /** Opened before the phone rings, so that a talk that cannot be held rings nobody and nobody waits in silence. */
  timer?: ReturnType<typeof setTimeout>;
  talk?: OperatorLeg;
  close?: () => Promise<void>;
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
    const to = purpose === 'confirm' ? phone.pending : phone.number;
    if (to === null && purpose === 'status') return refuse(REFUSED.noNumber);
    if (by === 'agent' && !phone.agents) return refuse(REFUSED.agentsOff);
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

  /** What was said is written down after every turn. The first words of the operator confirm a number just typed. */
  function kept(attempt: Attempt, { lines, followUps, wrongPerson }: SaidSoFar): void {
    write(() => changeCall(home, attempt.id, { lines: [...lines], follow_ups: [...followUps] }));
    if (wrongPerson) write(() => forgetNumber(home, attempt.to));
    else if (attempt.purpose === 'confirm' && !attempt.machine && lines.some((line) => line.who === 'operator')) {
      write(() => confirmNumber(home, attempt.to, clock.now()));
    }
  }

  async function openTalk(attempt: Attempt): Promise<void> {
    const stored = await readUpdate(home);
    const { close, ...leg } = await deps.open(attempt.role, {
      ...(stored === undefined
        ? {}
        : { update: { body: stored.update, setAt: localTime(stored.set_at, attempt.zone) } }),
      save: (said) => kept(attempt, said),
    });
    attempt.close = close;
    if (open !== attempt) return close();
    attempt.talk = { ...leg, ended: () => over(attempt, 'done') };
  }

  async function handle(event: OperatorCallEvent): Promise<OperatorCallStep> {
    const attempt = open;
    if (
      attempt?.talk === undefined ||
      attempt.from !== event.from ||
      attempt.to !== event.to ||
      (attempt.request !== undefined && event.request !== '' && attempt.request !== event.request) ||
      (attempt.leg !== undefined && event.leg !== '' && attempt.leg !== event.leg)
    ) {
      return { do: 'hangup' };
    }
    if (event.kind === 'machine') {
      // Only written down: it can be wrong about a call screener, and the operator may pick up after one.
      attempt.machine = true;
      write(() => changeCall(home, attempt.id, { machine: true }));
      return { do: 'hangup' };
    }
    if (event.kind === 'end') {
      over(attempt, attempt.phase === 'ringing' ? 'not_answered' : 'done');
      return { do: 'hangup' };
    }
    if (event.leg === '') return { do: 'hangup' };
    if (attempt.phase === 'ringing') {
      attempt.leg = event.leg;
      attempt.phase = 'talking';
      until(attempt, TALK_MS, 'done');
      const lines: SaidLine[] = [{ who: 'assistant', text: attempt.talk.greeting }];
      const answered_at = clock.now();
      write(() => changeCall(home, attempt.id, { state: 'talking', answered_at, lines }));
    }
    return { do: 'talk', leg: attempt.talk };
  }

  return {
    // One post at a time: an answer sent twice is one talk.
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
          zone: plan.zone,
          phase: 'ringing',
          machine: false,
        };
        open = attempt;
      } finally {
        starting = false;
      }
      until(attempt, RING_MS, 'not_answered');
      try {
        await openTalk(attempt);
        if (open !== attempt) return refuse(REFUSED.dial);
        attempt.request = await ringOperator(home, plan.line, purpose);
      } catch (error) {
        if (error instanceof OperatorCallRefusal) throw error;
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
