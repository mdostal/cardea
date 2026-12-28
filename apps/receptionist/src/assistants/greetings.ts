// The greetings of an assistant (PANT-3657): a list of lines of four kinds, each line and each kind with a switch and
// each line for the phone, meetings or both (PANT-3754), and one of them put together for a call or a meeting. Pure: storage and the pick kept for a caller are in greeting-picks.ts.
//
// The role decides which question is asked (an outside role asks who is calling, a role for the team offers help);
// the assistant decides how. Without a hello that may be said there is no greeting, and today's line is said.
import { claimsHuman } from '@cardea/conversation';
import { z } from 'zod';
import { mannerLine } from '../character/manner.js';
import { renderGreeting } from '../screening/config.js';
import type { RoleAudience } from './model.js';

export const GREETING_KINDS = ['hello', 'extra', 'asks_who', 'offers_help'] as const;
export type GreetingKind = (typeof GREETING_KINDS)[number];

/**
 * Where a line is said (PANT-3754): on the phone, in a meeting, or both. A line stored before there was a choice is a
 * phone line: it was written for a caller.
 */
export const GREETING_USES = ['phone', 'meeting', 'both'] as const;
export type GreetingUse = (typeof GREETING_USES)[number];
/** Where a greeting is being said now. */
export type GreetingPlace = Exclude<GreetingUse, 'both'>;

export const usedIn = (use: GreetingUse, place: GreetingPlace): boolean => use === 'both' || use === place;

export const GREETING_CAPS = Object.freeze({
  /** One line as it is written. */
  line: 220,
  /** The whole greeting as it is said, names filled in. */
  whole: 220,
  /** Lines of one kind. */
  perKind: 12,
});

/** `assistant` and its cousins in the languages an operator is likely to write in, and what a machine is called. */
const CALLS_ITSELF: readonly RegExp[] = [
  /\b(?:assistants?|assistent\w*|assistante?s?|asistentes?|assistentes?|artificial|automat\w*|automatis\w*|virtual\w*|virtuel\w*|(?:chat|voice)?bots?|robots?)\b/i,
  /\b(?:voice|digital|phone) (?:agent|receptionist|helper|person|human|system)s?\b/i,
  /\banswering (?:service|machine)s?\b/i,
  /\b(?:i['’]m|i am|this is) (?:a|an|the|your|just a|only a) (?:machine|computer|program|programme|recording|software)\b/i,
  // Capitals only: "ai" is a word in French and Italian.
  /\bA\.?I\b/,
];

/** A word about what will be done for the caller. A greeting is said before anybody knows what they want. */
const PROMISES: readonly RegExp[] = [
  /\b(?:promis\w*|guarantee\w*|refund\w*|discount\w*|right away|for free|free of charge)\b/i,
  /\b(?:i|we)(?:['’]ll| will| shall| am going to| are going to|['’]m going to|['’]re going to)\s+(?:\w+\s+)?(?:call|get|put|make|fix|have|send|solve|sort|take|see|handle|give|find|help|connect|transfer|pass|book|be back|be right|do|let|answer)\b/i,
  /\b(?:you|they|he|she|somebody|someone)(?:['’]ll| will)\s+(?:\w+\s+)?(?:get|have|receive|hear|call)\b/i,
];

/** Why a line may not be said as this kind, or null when it may. */
export function greetingProblem(kind: GreetingKind, text: string): string | null {
  if (text === '') return 'is empty';
  if (text.length > GREETING_CAPS.line) return `is longer than ${GREETING_CAPS.line} characters`;
  if (kind === 'hello' && !text.includes('{name}')) return 'has no {name}: a hello says who is speaking';
  if (/[{}]/.test(text.replaceAll('{name}', '').replaceAll('{answers_for}', '')))
    return 'has a placeholder other than {name} and {answers_for}';
  if (CALLS_ITSELF.some((said) => said.test(text)))
    return 'says it is an assistant or a machine; leave that word out (write {answers_for} for the company name)';
  if (claimsHuman(text)) return 'says it is a person';
  if (PROMISES.some((promise) => promise.test(text))) return 'promises something';
  return null;
}

const greetingLineSchema = z.strictObject({
  kind: z.enum(GREETING_KINDS),
  text: z.string().max(2000).transform(mannerLine),
  /** False keeps the line in the list and never says it. */
  on: z.boolean().default(true),
  use: z.enum(GREETING_USES).default('phone'),
});

/** The lines of a list; whether each may be said is asked of `greetingsProblem`, which can tell why not. */
export const greetingLinesSchema = z.array(greetingLineSchema).max(GREETING_KINDS.length * GREETING_CAPS.perKind);

/** Why a list may not be stored, or undefined. It names the line by its place and never repeats its words. */
export function greetingsProblem(lines: readonly z.infer<typeof greetingLineSchema>[]): string | undefined {
  for (const [i, { kind, text }] of lines.entries()) {
    const problem = greetingProblem(kind, text);
    if (problem !== null) return `Line ${i + 1} (${kind}) ${problem}.`;
  }
  for (const kind of GREETING_KINDS) {
    const own = lines.filter((line) => line.kind === kind);
    if (own.length > GREETING_CAPS.perKind) return `At most ${GREETING_CAPS.perKind} lines of ${kind}.`;
    if (new Set(own.map((line) => line.text.toLowerCase())).size < own.length)
      return `The same line is there twice under ${kind}.`;
  }
  return undefined;
}

export const greetingsSchema = z.strictObject({
  lines: greetingLinesSchema,
  /** The kinds that are switched off as a whole; their lines keep their own switch. */
  off: z.array(z.enum(GREETING_KINDS)).transform((kinds) => GREETING_KINDS.filter((kind) => kinds.includes(kind))),
});
export type Greetings = z.infer<typeof greetingsSchema>;
export type GreetingLine = Greetings['lines'][number];

const storedSchema = z.object({
  lines: z.array(
    z.object({ kind: z.string(), text: z.string(), on: z.boolean(), use: z.enum(GREETING_USES).catch('phone') }),
  ),
  off: z.array(z.string()).default([]),
});

/**
 * A stored list. A line this build's rules refuse stays in it, so the operator sees it; it is never said
 * (`possibleGreetings` checks each line again).
 */
export function storedGreetings(json: string): Greetings | undefined {
  const parsed = storedSchema.safeParse(JSON.parse(json));
  if (!parsed.success) return undefined;
  const known = (kind: string): kind is GreetingKind => (GREETING_KINDS as readonly string[]).includes(kind);
  return {
    lines: parsed.data.lines.flatMap(({ kind, text, on, use }) => (known(kind) ? [{ kind, text, on, use }] : [])),
    off: parsed.data.off.filter(known),
  };
}

/** The lines of the list one greeting is made of, as they are written there. */
export interface GreetingParts {
  hello: string;
  extra: string | null;
  question: string | null;
}

/** A greeting as it is said, and the lines it was made of. */
export interface PickedGreeting {
  line: string;
  parts: GreetingParts;
}

/** Whom the greeting is for: the role's side of the wall, where it is said, and the names filled in. */
export interface GreetingSetting {
  audience: RoleAudience;
  /** A phone call when absent. */
  place?: GreetingPlace | undefined;
  receptionistName: string;
  assistantName?: string | undefined;
}

export const questionKind = (audience: RoleAudience): GreetingKind =>
  audience === 'inside' ? 'offers_help' : 'asks_who';

/** The lines of one kind that may be said here: the kind is on, the line is on and for here, and it keeps the rules. */
function sayable(list: Greetings, kind: GreetingKind, place: GreetingPlace): string[] {
  if (list.off.includes(kind)) return [];
  return list.lines
    .filter(
      (line) =>
        line.kind === kind && line.on && usedIn(line.use, place) && greetingProblem(kind, line.text) === null,
    )
    .map((line) => line.text);
}

export const sayPart = (text: string, to: GreetingSetting): string =>
  renderGreeting(text, to.receptionistName, to.assistantName);

export function sayGreeting({ hello, extra, question }: GreetingParts, to: GreetingSetting): string {
  return [hello, extra, question].flatMap((part) => (part === null ? [] : [sayPart(part, to)])).join(' ');
}

/** Every greeting the list can give for this role that is short enough; those with a question only, if any has one. */
export function possibleGreetings(list: Greetings, to: GreetingSetting): PickedGreeting[] {
  const place = to.place ?? 'phone';
  const extras = [...sayable(list, 'extra', place), null];
  const questions = [...sayable(list, questionKind(to.audience), place), null];
  const all = sayable(list, 'hello', place).flatMap((hello) =>
    questions.flatMap((question) =>
      extras.map((extra): PickedGreeting => {
        const parts = { hello, extra, question };
        return { line: sayGreeting(parts, to), parts };
      }),
    ),
  );
  const fitting = all.filter(({ line }) => line.length <= GREETING_CAPS.whole);
  const asking = fitting.filter(({ parts }) => parts.question !== null);
  return asking.length > 0 ? asking : fitting;
}

/**
 * One greeting for a call, or undefined when nothing usable is on. It is never the one this caller heard last while
 * the list can give another; the most of its lines are new to them, and an extra is said when one fits.
 */
export function pickGreeting(
  list: Greetings,
  to: GreetingSetting,
  opts: { last?: GreetingParts | undefined; random?: (() => number) | undefined } = {},
): PickedGreeting | undefined {
  const all = possibleGreetings(list, to);
  const { last } = opts;
  const same = ({ parts }: PickedGreeting) =>
    last !== undefined && parts.hello === last.hello && parts.extra === last.extra && parts.question === last.question;
  const others = all.filter((one) => !same(one));
  const score = ({ parts }: PickedGreeting): number =>
    (parts.extra === null ? 0 : 0.5) +
    (['hello', 'extra', 'question'] as const).filter((part) => parts[part] !== null && parts[part] !== last?.[part])
      .length;
  const pool = others.length > 0 ? others : all;
  const best = Math.max(...pool.map(score));
  const top = pool.filter((one) => score(one) === best);
  return top[Math.min(top.length - 1, Math.floor((opts.random ?? Math.random)() * top.length))];
}
