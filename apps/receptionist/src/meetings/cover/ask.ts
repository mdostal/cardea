// Cover for me (s19-ask-first): before the assistant stands in for a late operator, it asks them.
//
// One controller per meeting in cover mode. Pure apart from the clock it is given: what it decides goes
// out through `on`, and the live meeting turns that into the live view, a push and a notice (live.ts).
//
// - Two minutes before N (at once when N is 2 or less), and only when somebody besides the assistant and
//   recorder bots is there, it asks once: "3 people are waiting in *title*. I start at 10:05."
// - No answer: it starts at N. `start_now` starts at once; `wait_5` moves the start 5 minutes, three times
//   at most (then it is not offered, and refused); `notes_only` keeps notes; `cancel` says one line and
//   leaves. A later wait asks again two minutes before the new start.
// - Said ahead of time (`meetings.cover.say`): `late` starts without asking once somebody is there; `wait`
//   keeps notes only. A later word replaces an earlier one, until it stands in or leaves.
// - Joined after N had passed: it asks at once and starts 2 minutes later unless told otherwise (G17).
// - Never alone: with nobody else in the room nothing is asked and nothing starts; the start waits.
//
// Answers reach it only through `reply` and `say`, which only the operator's own surfaces call (G2).
// Nothing the room, the chat or a notice channel says ever reaches it.

import type { HandBackBy } from './hand-back.js';

/**
 * The operator's answers (`meetings.cover.reply`): the four to the ask, then `hand_back` (it stops hosting, says
 * where things stand and goes back to notes) and `carry_on` (after a hand-back, it hosts again, with no new
 * opening line) (s19-hand-back).
 */
export const COVER_REPLIES = ['start_now', 'wait_5', 'notes_only', 'cancel', 'hand_back', 'carry_on'] as const;
export type CoverReply = (typeof COVER_REPLIES)[number];
/** The answers the ask itself offers. */
export const COVER_ASK_OFFERS = ['start_now', 'wait_5', 'notes_only', 'cancel'] as const;
export type CoverAskOffer = (typeof COVER_ASK_OFFERS)[number];

/** What the operator can say ahead of time (`meetings.cover.say`). */
export const COVER_SAYS = ['late', 'wait'] as const;
export type CoverSay = (typeof COVER_SAYS)[number];

/** How long before the start it asks, and how long after a late join or a late arrival it starts. */
export const COVER_ASK_LEAD_MS = 2 * 60_000;
/** What `wait_5` adds to the start, and how often it may. */
export const COVER_WAIT_MS = 5 * 60_000;
export const COVER_WAITS_MAX = 3;

/** Where the controller stands. */
export type CoverPhase = 'waiting' | 'asked' | 'hosting' | 'notes' | 'left';

/** Why it stood in, kept to notes, or left. */
export type CoverWhy =
  | 'no_answer'
  | 'start_now'
  | 'said_late'
  | 'notes_only'
  | 'said_wait'
  | 'cancel'
  /** Somebody in the room asked it to stop hosting (s19-step-in). */
  | 'room_stop'
  /** The operator arrived, or pressed "I am here" or "hand back": notes again (s19-hand-back). */
  | 'hand_back'
  /** After a hand-back, the operator told it to carry on hosting (s19-hand-back). */
  | 'carry_on';

export type CoverDecision =
  | { type: 'asked'; waiting: number; startsAt: number; offers: readonly CoverAskOffer[] }
  | { type: 'started'; why: Extract<CoverWhy, 'no_answer' | 'start_now' | 'said_late'> }
  | { type: 'notes'; why: Extract<CoverWhy, 'notes_only' | 'said_wait' | 'room_stop'> }
  /** It hosted and hands back to the operator (s19-hand-back). */
  | { type: 'handed_back'; by: HandBackBy; at: number }
  /** Handed back, the operator told it to host again: no new opening (s19-hand-back). */
  | { type: 'carried_on'; at: number }
  | { type: 'cancelled' };

export interface CoverClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CoverAskDeps {
  clock: CoverClock;
  /** The scheduled start of the meeting; for a meeting joined by hand, when it got in. */
  startsAt: number;
  /** N: whole minutes after the start it waits for the operator. */
  afterMinutes: number;
  /** What the operator said ahead of time, as stored when the meeting was joined. */
  said?: CoverSay;
  /** Every decision, in order. Called synchronously; a throw is the caller's to keep. */
  on(decision: CoverDecision): void;
}

export type CoverAnswerResult =
  { ok: true; phase: CoverPhase; startsAt: number; waitsLeft: number } | { ok: false; reason: string };

export interface CoverStatus {
  phase: CoverPhase;
  /** When it stands in if nothing changes. */
  startsAt: number;
  waitsLeft: number;
  /** People in the room besides the assistant and recorder bots, as last counted. */
  waiting: number;
  said?: CoverSay;
}

export interface CoverAsk {
  /** People in the room besides the assistant and recorder bots; 0 when it is alone. */
  people(others: number): void;
  reply(answer: CoverReply): CoverAnswerResult;
  say(word: CoverSay): CoverAnswerResult;
  status(): CoverStatus;
  /**
   * Somebody in the room asked it to stop hosting (s19-step-in): notes only for the rest of the meeting. It only
   * ever takes hosting away, never starts it; false where it was not hosting.
   */
  stopHosting(): boolean;
  /**
   * The operator is here (s19-hand-back): seen in the room, or pressed "I am here". Hosting stops and it goes
   * back to notes; false where it was not hosting. A name on a tile only ever narrows, so a guest renamed to the
   * operator's name makes it hand back too; the real operator can `carry_on`.
   */
  handBack(by: HandBackBy): boolean;
  /**
   * The operator chose that it only listens in this meeting (PANT-4301): it neither asks nor stands in any more, and
   * stops hosting where it did. The operator's latest word, so nothing said ahead of time brings it back.
   */
  listenOnly(): void;
  /** Whether it handed back and may carry on. */
  handedBack(): boolean;
  close(): void;
}

/** The ask, as the live view and a notice say it. Every value is the assistant's own: the title is plain text. */
export function coverAskLine(waiting: number, title: string | undefined, startsAt: number, timeZone: string): string {
  const who = waiting === 1 ? '1 person is waiting' : `${waiting} people are waiting`;
  const where = title === undefined || title.trim() === '' ? '' : ` in ${title.trim()}`;
  return `${who}${where}. I start at ${clockTime(startsAt, timeZone)}.`;
}

/** The one line it says in the room on `cancel` before it leaves (decision 5 (a)). */
export function coverCancelLine(spokenName: string): string {
  return `${spokenName} can't make it to this meeting. I will let ${spokenName} know you were here.`;
}

/** "10:05" in `timeZone`, 24-hour. */
export function clockTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    new Date(ms),
  );
}

export function createCoverAsk(deps: CoverAskDeps): CoverAsk {
  const { clock } = deps;
  const after = deps.afterMinutes * 60_000;
  let phase: CoverPhase = 'waiting';
  let said: CoverSay | undefined = deps.said;
  let waiting = 0;
  let waits = 0;
  let startsAt = deps.startsAt + after;
  /** The start the last ask named; asked again only for a new one. */
  let askedFor: number | undefined;
  /** Told to start now while nobody else was there: starts once somebody comes. */
  let startWhenSomebody = false;
  let timer: unknown;

  // Joined after N had passed: ask at once, start 2 minutes later (G17).
  if (clock.now() >= startsAt) startsAt = clock.now() + COVER_ASK_LEAD_MS;

  const askAt = (): number => (after <= COVER_ASK_LEAD_MS ? deps.startsAt : startsAt - COVER_ASK_LEAD_MS);
  const offers = (): CoverAskOffer[] => COVER_ASK_OFFERS.filter((one) => one !== 'wait_5' || waits < COVER_WAITS_MAX);
  /** It hosted and handed back; only `carry_on` from the operator's surfaces hosts again. */
  let handedBack = false;
  const open = (): boolean => phase === 'waiting' || phase === 'asked';

  const settle = (next: CoverPhase): void => {
    phase = next;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };
  const start = (why: Extract<CoverWhy, 'no_answer' | 'start_now' | 'said_late'>): void => {
    settle('hosting');
    deps.on({ type: 'started', why });
  };
  const notes = (why: Extract<CoverWhy, 'notes_only' | 'said_wait' | 'room_stop'>): void => {
    settle('notes');
    deps.on({ type: 'notes', why });
  };

  /** Decides what is due now and sets the timer for what is due next. */
  const step = (): void => {
    if (!open()) return;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    if (said === 'wait') {
      notes('said_wait');
      return;
    }
    // Never alone: nothing is asked and nothing starts until somebody else is there.
    if (waiting === 0) return;
    if (said === 'late' || startWhenSomebody) {
      start(said === 'late' ? 'said_late' : 'start_now');
      return;
    }
    const now = clock.now();
    // Somebody came after the start was due and was never asked: ask now, start 2 minutes later.
    if (now >= startsAt && askedFor !== startsAt) startsAt = now + COVER_ASK_LEAD_MS;
    if (now >= startsAt) {
      start('no_answer');
      return;
    }
    if (now >= askAt() && askedFor !== startsAt) {
      askedFor = startsAt;
      phase = 'asked';
      deps.on({ type: 'asked', waiting, startsAt, offers: offers() });
    }
    const next = askedFor === startsAt ? startsAt : askAt();
    timer = clock.setTimeout(step, Math.max(0, next - now));
  };

  const handBack = (by: HandBackBy): boolean => {
    if (phase !== 'hosting') return false;
    settle('notes');
    handedBack = true;
    deps.on({ type: 'handed_back', by, at: clock.now() });
    return true;
  };

  const answered = (): CoverAnswerResult => ({ ok: true, phase, startsAt, waitsLeft: COVER_WAITS_MAX - waits });
  const closedReason = (): string =>
    phase === 'hosting'
      ? 'It already stands in for you in this meeting.'
      : phase === 'left'
        ? 'It has left this meeting.'
        : 'It keeps notes only in this meeting.';

  step();

  return {
    people(others) {
      waiting = Math.max(0, Math.floor(others));
      step();
    },
    reply(answer) {
      if (answer === 'hand_back') {
        if (!handBack('button')) return { ok: false, reason: 'It is not hosting for you in this meeting.' };
        return answered();
      }
      if (answer === 'carry_on') {
        if (phase !== 'notes' || !handedBack)
          return {
            ok: false,
            reason:
              phase === 'hosting'
                ? 'It already stands in for you in this meeting.'
                : 'It can only carry on hosting after it handed the meeting back to you.',
          };
        handedBack = false;
        phase = 'hosting';
        deps.on({ type: 'carried_on', at: clock.now() });
        return answered();
      }
      if (!open()) return { ok: false, reason: closedReason() };
      switch (answer) {
        case 'start_now':
          if (waiting === 0) {
            startWhenSomebody = true;
            return answered();
          }
          start('start_now');
          return answered();
        case 'wait_5':
          if (waits >= COVER_WAITS_MAX)
            return {
              ok: false,
              reason: `It has already waited ${COVER_WAITS_MAX} times; start now, notes only or cancel.`,
            };
          waits += 1;
          startsAt += COVER_WAIT_MS;
          phase = 'waiting';
          step();
          return answered();
        case 'notes_only':
          notes('notes_only');
          return answered();
        case 'cancel':
          settle('left');
          deps.on({ type: 'cancelled' });
          return answered();
      }
    },
    say(word) {
      if (!open()) return { ok: false, reason: closedReason() };
      said = word;
      // A later word replaces an earlier one, and with it any "start now" given while it was alone.
      startWhenSomebody = false;
      step();
      return answered();
    },
    status: () => ({
      phase,
      startsAt,
      waitsLeft: COVER_WAITS_MAX - waits,
      waiting,
      ...(said === undefined ? {} : { said }),
    }),
    stopHosting() {
      if (phase !== 'hosting') return false;
      notes('room_stop');
      return true;
    },
    listenOnly() {
      handedBack = false;
      if (open() || phase === 'hosting') notes('notes_only');
    },
    handBack,
    handedBack: () => handedBack,
    close() {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    },
  };
}
