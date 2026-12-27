// One setup interview as it runs (S16-09, D105). It uses the ordinary conversation engine: one model call
// per turn, no tools, the same guard and monitor. This file puts itself around that model call. The model
// notes what was said and words the next question; code here decides what is noted, what is still missing,
// whether a question may be asked, when a summary is read back and when the interview is over.
import {
  buildModelInput,
  type ContentPart,
  type ConversationLimits,
  firstNumberLimits,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  memoryPart,
  systemNotice,
  type Turn,
  type TurnDecision,
  type TurnHandler,
} from '@cardea/conversation';
import { z } from 'zod';
import { plain } from '../meetings/behaviour/text.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import {
  active,
  answerAt,
  applyNotes,
  assume,
  type Checklist,
  COMPANY,
  type Default,
  type Gap,
  gapsOf,
  isOwnItem,
  keepUnfiled,
  keyOf,
  type Note,
} from './checklist.js';
import { gapTalkOf } from './gap-talk.js';
import {
  agreesTo,
  asksForAChange,
  asksHowToStart,
  asksSomething,
  asksToWait,
  filedBy,
  fileTelling,
  insiderRule,
  isBareNo,
  isNothing,
  isPlainYes,
  isUnsure,
  namesZone,
  saysBack,
  sentences,
  takesLeave,
  unfiledIn,
  wantsAgain,
  zoneIn,
} from './hearing.js';
import { CHOICES, type CompanyItem, ITEM_IDS, ITEMS, type ItemId, OFFERS_DEFAULT } from './items.js';
import { infer, saysAlone } from './known.js';
import {
  BACK_LINE,
  CANNOT_LINE,
  FINISHED_LINE,
  openingLine,
  PAUSED_LINE,
  SECRET_LINE,
  START_LINE,
  STOPPED_LINE,
  STUMBLES,
  spoken,
  WAIT_LINE,
  WAIT_MINUTES,
  wordsIn,
  zoneAloud,
} from './lines.js';
import { agree, correctionPiece, linesOf, nextPiece, type Piece, samePiece, skip, TRIES_MAX } from './readback.js';
import { type Cleaned, type Expecting, withoutSecrets } from './secrets.js';
import { learnSpelling, respell } from './spelling.js';
import { type TypedNote, takeTyped } from './typed.js';

const MINUTE = 60_000;
/** After this long the questions that have a safe default are no longer asked, so the call ends in good time. */
export const WRAP_UP_AFTER_MS = 18 * MINUTE;
/** The longest reply, in characters: the engine's own cap on what one turn says. */
const SAY_MAX = 600;
/** How long it waits after "I will be right back" (PANT-3398); the duration limit still counts. */
export const WAIT_MS = WAIT_MINUTES * MINUTE;
/** One model call; the answer holds notes as well as speech, so it takes longer than a call's. */
const MODEL_TIMEOUT_MS = 15_000;

/**
 * An interview runs far longer than a call from a stranger, and "I'm not sure" may be said many times without
 * being a loop. No tools, as everywhere.
 */
export const INTAKE_LIMITS: Readonly<ConversationLimits> = Object.freeze({
  ...firstNumberLimits,
  maxTurns: 250,
  maxDurationMs: 45 * MINUTE,
  maxRepeatedReplies: 10,
  maxOutputCharsPerTurn: SAY_MAX,
  maxSilenceMs: 90_000,
  maxTokensPerTurn: 4000,
  maxCostUnits: 6_000_000,
});

const NoteSchema = z.strictObject({
  item: z.enum(ITEM_IDS),
  about: z.string().max(80),
  value: z.string().max(1000),
  quote: z.string().max(2000),
  sure: z.boolean(),
  choice: z.enum(CHOICES).nullable(),
});

/** What the model answers each turn: its notes, then what it asks about, then what it says. */
export const IntakeDecisionSchema = z.strictObject({
  notes: z.array(NoteSchema),
  drop: z.array(z.string().max(80)),
  /** They said that what was just read out is right. */
  agrees: z.boolean(),
  asks: z.strictObject({ item: z.enum(ITEM_IDS), about: z.string().max(80), follow_up: z.boolean() }).nullable(),
  end: z.boolean(),
  say: z.string().max(2000),
});
export type IntakeDecision = z.infer<typeof IntakeDecisionSchema>;

export interface IntakeSessionDeps {
  /** Its name: one about missing knowledge asks only what the name says (gap-talk.ts). */
  interviewName?: string;
  checklist: Checklist;
  /** The interview was started before. */
  resumed: boolean;
  clock: { now(): number };
  /** The time zone suggested with the working hours; this machine's when left out. */
  timeZone?: string;
  /** The notes typed by hand so far, read before every turn (typed.ts). */
  typed?(): Promise<readonly TypedNote[]>;
  /** Called after every turn with what is held now; `finished` once everything was asked and agreed. */
  save(checklist: Checklist, finished: boolean): Promise<void>;
  warn?(error: unknown, message: string): void;
}

export interface IntakeSession {
  /** What a transcript or an event keeps of a turn in place of its text; undefined when it may be kept as it is. */
  mask(turn: Turn): string | undefined;
  /** The first words; `announced` is what a meeting has to be told before them. */
  opening(announced?: string): string;
  /** The model of the conversation, wrapped: it takes the interview's schema and gives the engine's decision. */
  model(llm: LlmAdapter): LlmAdapter;
  /** Outermost around the engine: takes secrets out of a turn and saves the checklist after it. */
  handler(inner: TurnHandler): TurnHandler;
  checklist(): Checklist;
  /** Names that are spelled right, for whoever writes down what is heard. */
  names(): readonly string[];
  /**
   * Until when they asked it to wait: silence is not counted before then, in a call or a meeting. Undefined
   * when it is not waiting. The next thing they say ends the wait.
   */
  waitingUntil(): number | undefined;
}

const partyText = (turn: Turn): string =>
  turn.parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join(' ');

const STOPS =
  /\b(?:good ?bye|bye|(?:have|need|got|gotta) (?:to )?(?:go|run|leave|jump)|gotta (?:go|run)|stop (?:here|now|there|for|this|the)|lets stop|pause|later|another (?:time|day)|tomorrow|hang up|leave it (?:there|here)|enough for (?:today|now)|out of time|finish (?:here|up)|call (?:you|me) back|pick (?:this|it) up|wrap (?:up|this up|it up))\b/;
/** A question the interview never asks, whatever the model writes. */
const ASKS_SECRET = /\b(?:pass ?(?:word|code|phrase)|pin|api key|card number|security code)s?\b/i;

/** The most words of a reply that reads something back, its reaction included. */
const READING_WORDS = 60;
/** Items whose first question is worded by code, because it carries a suggestion a plain yes agrees to. */
const PROPOSED: readonly ItemId[] = ['call_kinds', 'hours', 'time_zone'];
/** The items that are a name: another spelling of one is a correction. */
const NAMED: readonly CompanyItem[] = ['company_name', 'name', 'hand_over_to'];
/** An open question about which calls there are, in whatever words. */
const ASKS_CALLS = /\b(?:what|which|every|all|any|only some|kinds?|sorts?|types?)\b.*\bcalls?\b/i;

/** Something said to them that a yes agrees to. */
interface Offer {
  gap: Gap;
  by: Default;
  /** Suggested beside another question: a yes anywhere in the answer takes it. */
  beside?: true;
}

/** What is said next when code decides it. */
type Move =
  | { kind: 'ask'; gap: Gap; text: string; offers: Offer[] }
  | ({ kind: 'read' } & Piece)
  /** About what was just read out; it goes on waiting. */
  | { kind: 'again'; text: string }
  | { kind: 'done' };

export function createIntakeSession(deps: IntakeSessionDeps): IntakeSession {
  const startedAt = deps.clock.now();
  const gapTalk = gapTalkOf(deps.interviewName);
  /** As of the last finished turn. */
  let committed = structuredClone(deps.checklist);
  /** With what the reply being made changes; it becomes `committed` when the next turn starts. */
  let working = committed;
  let finished = false;
  /** Everything said this session, secrets taken out. */
  const said: string[] = [];
  /** What was said in turns that got no model answer yet. */
  let unheard: string[] = [];
  let expecting: Expecting;
  let failures = 0;
  /** Replies in a row that asked something outside the checklist. */
  let loose = 0;
  let looseNext = 0;
  /** What the last reply suggested, the item it asked about, and the question it ended with. */
  let offered: Offer[] = [];
  let offeredNext: Offer[] = [];
  let about: Gap | undefined;
  let aboutNext: Gap | undefined;
  let lastQuestion = '';
  let questionNext = '';
  let now: Cleaned = { text: '', removed: false, next: undefined };
  /** They stepped away (PANT-3398): until when it waits. */
  let waitUntil: number | undefined;
  /** It was waiting when this turn began. */
  let wasWaiting = false;
  const cleaned = new WeakMap<Turn, Cleaned>();

  // An item asked about in a call that dropped was never refused: it is asked again from the start.
  for (const gap of gapsOf(committed)) delete committed.asked[keyOf(gap)];
  if (committed.company.other === undefined) delete committed.asked.other;
  // What was being read when the call ended is read again; what was agreed to before stays agreed.
  committed.pending = [];
  committed.tries = {};
  committed.skipped = {};
  const zone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const clean = (turn: Turn): Cleaned => {
    const seen = cleaned.get(turn);
    if (seen !== undefined) return seen;
    const result = withoutSecrets(partyText(turn), expecting);
    expecting = result.next;
    cleaned.set(turn, result);
    return result;
  };

  const timeUp = (): boolean => deps.clock.now() - startedAt >= WRAP_UP_AFTER_MS;

  /** What is suggested for an item, and taken when nobody answers it. */
  const defaultOf = (list: Checklist, item: ItemId): Default => {
    const { fallback, choice } = ITEMS[item];
    if (item === 'time_zone') return { value: zone };
    // With one receptionist, the calls it takes are the ones they already told about.
    const callers = list.company.callers;
    if (item === 'call_kinds' && active(list).length === 1 && callers?.state === 'known') {
      return { value: callers.value };
    }
    return { value: fallback, ...(choice === undefined ? {} : { choice }) };
  };

  /** The question for a gap, `asked` times asked before, with what a yes to it takes. */
  const questionFor = (list: Checklist, gap: Gap, asked: number): { text: string; offers: Offer[] } => {
    const item = ITEMS[gap.item];
    const by = defaultOf(list, gap.item);
    const one = active(list).find(({ id }) => id === gap.about);
    const who = one ? spoken(one) : 'your receptionist';
    const words = (text: string) => text.replace('{who}', who).replace('{zone}', zoneAloud(zone));
    if (gap.item === 'call_kinds' && asked === 0 && by.value !== item.fallback) {
      const calls = by.value.replace(/[.\s]+$/, '');
      return {
        text:
          wordsIn(calls) > 30
            ? `So ${who} takes all the calls you told me about, right?`
            : `So ${who} takes all of those: ${calls}. Is that right?`,
        offers: [{ gap, by }],
      };
    }
    const offers: Offer[] =
      (asked > 0 && OFFERS_DEFAULT.has(gap.item)) || gap.item === 'time_zone' ? [{ gap, by }] : [];
    if (gap.item === 'hours' && list.company.time_zone?.state !== 'known') {
      offers.push({ gap: { item: 'time_zone', about: COMPANY }, by: { value: zone }, beside: true });
    }
    return { text: words(asked === 0 ? item.ask : item.again), offers };
  };

  const nextMove = (list: Checklist): Move => {
    for (;;) {
      const gap = gapsOf(list)[0];
      if (gap === undefined) break;
      const asked = list.asked[keyOf(gap)] ?? 0;
      const item = ITEMS[gap.item];
      // The zone was suggested with the question about the hours: it is not asked about once more.
      const suggested = gap.item === 'time_zone' && (list.asked.hours ?? 0) > 0;
      if (suggested || asked >= (item.once ? 1 : 2) || (timeUp() && item.needed !== true)) {
        assume(list, gap, undefined, defaultOf(list, gap.item));
        continue;
      }
      return { kind: 'ask', gap, ...questionFor(list, gap, asked) };
    }
    const piece = nextPiece(list);
    if (piece !== undefined) return { kind: 'read', ...piece };
    if (list.company.other === undefined && (list.asked.other ?? 0) === 0) {
      return { kind: 'ask', gap: { item: 'other', about: COMPANY }, text: ITEMS.other.ask, offers: [] };
    }
    return { kind: 'done' };
  };

  /** Counts what is about to be said. */
  const count = (list: Checklist, move: Move): void => {
    if (move.kind === 'ask') {
      list.asked[keyOf(move.gap)] = (list.asked[keyOf(move.gap)] ?? 0) + 1;
      aboutNext = move.gap;
      offeredNext = move.offers;
    }
    if (move.kind === 'ask') list.pending = [];
    if (move.kind === 'read') list.pending = [...new Set([...list.pending, ...move.ids])];
  };

  const notice = (list: Checklist): string => {
    const open = gapsOf(list);
    const lines = open.slice(0, 6).map((gap) => {
      const { about: what, fallback } = ITEMS[gap.item];
      const whose = gap.about === COMPANY ? '' : ` for ${gap.about}`;
      const suggest = gap.item === 'time_zone' ? zoneAloud(zone) : fallback;
      return `- ${gap.item}${whose}: ${what}. If they are unsure, suggest: ${suggest}.`;
    });
    const guessed = [
      ...Object.entries(list.company).map(([item, answer]) => [item, answer] as const),
      ...active(list).flatMap(({ id, items }) =>
        Object.entries(items).map(([item, answer]) => [`${item} for ${id}`, answer] as const),
      ),
    ].filter(([, answer]) => answer?.state === 'assumed');
    return [
      open.length === 0
        ? 'Nothing is missing. What you know is read out for you: only react in a few words, set asks to null and ask nothing.'
        : `Open items, in order:\n${lines.join('\n')}`,
      ...(open.length > 6 ? [`After those: ${open.slice(6).map(keyOf).join(', ')}.`] : []),
      ...(guessed.length === 0
        ? []
        : [
            `Only guessed so far, note them again when they say anything about them: ${guessed.map(([key]) => key).join(', ')}.`,
          ]),
      `Receptionist ids: ${
        active(list)
          .map(({ id }) => id)
          .join(', ') || 'none yet'
      }.`,
      ...(list.pending.length === 0
        ? []
        : [
            `Just read out, waiting for their yes or a correction: ${list.pending.join(', ')}. Note a correction under the item it changes.`,
          ]),
      ...(timeUp() ? ['The time is nearly over: keep it very short.'] : []),
    ].join('\n');
  };

  /** The names of this install and the ones they corrected. */
  const names = (list: Checklist): string[] => [
    ...new Set([...(list.known?.names ?? []), ...Object.values(list.respelled)]),
  ];

  /** The checklist as data: everything in it is what somebody said, or a default. */
  const held = (list: Checklist): string => {
    const values = (items: object) =>
      Object.fromEntries(
        Object.entries(items as Record<string, { value: string; state: string }>).map(([item, answer]) => [
          item,
          answer.state === 'known' ? answer.value : `${answer.value} (assumed)`,
        ]),
      );
    return `Checklist so far: ${JSON.stringify({
      company: values(list.company),
      receptionists: active(list).map((one) => ({ id: one.id, name: one.label, ...values(one.items) })),
      ...(unheard.length === 0 ? {} : { said_but_not_noted_yet: unheard }),
      ...(list.unfiled.length === 0 ? {} : { said_but_not_filed: list.unfiled }),
      ...(list.known === undefined || list.known.facts.length === 0 ? {} : { known_facts: list.known.facts }),
      ...(names(list).length === 0 ? {} : { names_spelled_right: names(list) }),
    })}`;
  };

  /** Whether the model may ask what it wants to ask; the gap as the checklist names it. */
  const allowed = (list: Checklist, asks: IntakeDecision['asks'], noted: ReadonlySet<string>): Gap | undefined => {
    if (asks === null) return undefined;
    const people = active(list);
    const name = plain(asks.about.replace(/^new:/, ''));
    const one = isOwnItem(asks.item)
      ? (people.find(({ id, label }) => id === asks.about || plain(label) === name) ??
        (people.length === 1 ? people[0] : undefined))
      : undefined;
    if (isOwnItem(asks.item) && one === undefined) return undefined;
    const gap: Gap = { item: asks.item, about: one?.id ?? COMPANY };
    const key = keyOf(gap);
    if (gap.item === 'other') return undefined;
    if (answerAt(list, gap) !== undefined) {
      // A suggestion was made and answered: asking again in other words is what tires people.
      if (PROPOSED.includes(gap.item) || ITEMS[gap.item].once) return undefined;
      if (!asks.follow_up || !noted.has(key) || list.followed.includes(key)) return undefined;
      list.followed.push(key);
      return gap;
    }
    if (!gapsOf(list).some((open) => keyOf(open) === key)) return undefined;
    if ((list.asked[key] ?? 0) >= (ITEMS[gap.item].once ? 1 : 2) || (timeUp() && ITEMS[gap.item].needed !== true))
      return undefined;
    return gap;
  };

  /** The model's notes, with what it dropped or filed in the wrong place put right. */
  const corrected = (list: Checklist, given: IntakeDecision, text: string): Note[] => {
    const notes = fileTelling(given.notes, text, list.company.may_say?.state !== 'known').filter(
      ({ item, value, quote, sure }) => {
        if (item === 'other') return !isNothing(text) && !agreesTo(quote) && !isUnsure(quote);
        if (item !== 'time_zone') return true;
        // Working hours alone say nothing about the zone; a yes does when one was suggested.
        const offer = offered.some(({ gap }) => gap.item === 'time_zone');
        return sure && (namesZone(value, quote) || (offer && isPlainYes(quote)));
      },
    );
    const hours = notes.find(({ item, sure }) => item === 'hours' && sure);
    const named = hours && (zoneIn(hours.quote) ?? zoneIn(hours.value));
    if (hours && named && !notes.some(({ item }) => item === 'time_zone')) {
      notes.push({ ...hours, item: 'time_zone', value: named, choice: null });
    }
    // "If one of us calls it can just take a message": half of an answer about whom it serves.
    const insider = insiderRule(text);
    const whom = notes.find(({ item }) => item === 'levels');
    const only = active(list).length === 1 ? active(list)[0] : undefined;
    const before = only && answerAt(list, { item: 'levels', about: only.id });
    if (insider !== undefined && (whom !== undefined || before !== undefined)) {
      const value = whom?.value ?? before?.value ?? '';
      const choice = whom?.choice ?? before?.choice ?? null;
      const has = new Set(plain(value).split(' '));
      if (!insider.words.every((word) => has.has(word)) && !(insider.onlyMessage && /\bmessages?\b/i.test(value))) {
        const full: Note = {
          item: 'levels',
          about: whom?.about ?? only?.id ?? COMPANY,
          value: `${value.replace(/[.\s]+$/, '')}; ${insider.rule[0]?.toLowerCase()}${insider.rule.slice(1)}`,
          quote: text,
          sure: true,
          // More than a message for their own people means it serves them too.
          choice: insider.onlyMessage ? choice : 'both',
        };
        if (whom === undefined) notes.push(full);
        else notes[notes.indexOf(whom)] = full;
      }
    }
    return notes;
  };

  /** What a yes takes, and every sentence that no note covers. */
  const settle = (list: Checklist, notes: readonly Note[], text: string): void => {
    for (const { gap, by, beside } of offered) {
      const yes = beside
        ? /\b(?:yes|yeah|yep|right|correct|fine|good|sure|exactly)\b/.test(plain(text)) &&
          !/\b(?:no|not|isnt)\b/.test(plain(text))
        : isPlainYes(text);
      if (yes && answerAt(list, gap)?.state !== 'known') assume(list, gap, text, by);
    }
    list.unfiled = list.unfiled.filter((sentence) => !filedBy(sentence, notes));
    for (const sentence of unfiledIn(text, notes)) keepUnfiled(list, sentence);
  };

  /** What follows from their answer to something read out, or to the last question; undefined to go on. */
  const answered = (list: Checklist, before: ReadonlyMap<string, string>, text: string, agrees: boolean) => {
    const waiting = list.pending.length > 0;
    if (!waiting && about?.item !== 'other') return undefined;
    // A correction may open a new question, such as the job of one more receptionist: that comes first.
    if (gapsOf(list).length > 0) return undefined;
    const changes = () => linesOf(list).filter((line) => before.get(line.id) !== line.text);
    let changed = changes();
    const question = sentences(text).some(asksSomething);
    const yes = agreesTo(text) || agrees;
    if (changed.length === 0 && !yes && !question && !isNothing(text) && !wantsAgain(text) && wordsIn(text) >= 4) {
      // They want something changed and the model wrote nothing down that shows.
      applyNotes(
        list,
        { notes: [{ item: 'other', about: COMPANY, value: text, quote: text, sure: true, choice: null }], drop: [] },
        said,
      );
      list.unfiled = list.unfiled.filter((sentence) => !text.includes(sentence));
      changed = changes();
    }
    if (changed.length > 0) {
      list.tries = {};
      return { kind: 'read', ...correctionPiece(list, changed) } satisfies Move;
    }
    if (!waiting) return undefined;
    if (yes) {
      agree(list, text);
      return undefined;
    }
    const tries = Math.max(0, ...list.pending.map((id) => list.tries[id] ?? 0)) + 1;
    if (tries >= TRIES_MAX) {
      skip(list);
      return undefined;
    }
    for (const id of list.pending) list.tries[id] = tries;
    if (wantsAgain(text)) return { kind: 'read', ...samePiece(list) } satisfies Move;
    if (isBareNo(text)) return { kind: 'again', text: 'What should I change?' } satisfies Move;
    return { kind: 'again', text: 'Is what I read out right, or should I change something?' } satisfies Move;
  };

  /** Turns the model's answer into the engine's, writing what it changes into `list`. */
  const decide = (list: Checklist, given: IntakeDecision): TurnDecision => {
    const text = now.text;
    const before = new Map(linesOf(list).map(({ id, text: line }) => [id, line]));
    // A plain yes to what was read out says nothing new: notes made from it would replace their own words.
    const onlyYes = list.pending.length > 0 && agreesTo(text);
    const notes = onlyYes ? [] : corrected(list, given, text);
    const spelledBefore = NAMED.map((item) => [item, list.company[item]?.value] as const);
    const noted = applyNotes(list, { notes, drop: onlyYes ? [] : given.drop }, said);
    // One correction of a name puts it right everywhere.
    for (const [item, was] of spelledBefore) {
      const is = list.company[item]?.value;
      if (was !== undefined && is !== undefined && is !== was) learnSpelling(list, was, is);
    }
    respell(list);
    settle(list, notes, text);
    infer(list, saysAlone(text));
    const follows = answered(list, before, text, given.agrees);

    const spokenBefore = sentences(withoutSecrets(given.say.replace(/\s+/g, ' ').trim()).text).filter(
      (one) => !takesLeave(one),
    );
    const reaction = now.removed ? SECRET_LINE : spokenBefore.filter((one) => !asksSomething(one)).join(' ');
    const join = (first: string, then: string, words = SAY_MAX): string => {
      const whole = `${first} ${then}`.trim();
      return whole.length <= SAY_MAX && wordsIn(whole) <= words ? whole : then.slice(0, SAY_MAX);
    };

    if (given.end && STOPS.test(plain(text))) {
      const left = nextMove(list);
      if (left.kind !== 'done')
        return { facts: {}, action: { type: 'end', reason: 'caller_request' }, say: PAUSED_LINE };
    }

    const questions = spokenBefore.filter(asksSomething);
    const question = questions.at(-1);
    // The company's name comes right after what it does, whatever the model would ask next.
    const next = gapsOf(list)[0];
    const nameFirst =
      next?.item === 'company_name' && (list.asked.company_name ?? 0) === 0 && given.asks?.item !== 'company_name';
    const own =
      follows === undefined && list.pending.length === 0 && !nameFirst ? allowed(list, given.asks, noted) : undefined;
    // Where code has a suggestion to make, that is asked in place of the model's open question.
    const scripted =
      own !== undefined && PROPOSED.includes(own.item) && answerAt(list, own) === undefined
        ? questionFor(list, own, list.asked[keyOf(own)] ?? 0)
        : undefined;
    if (own !== undefined && scripted !== undefined && scripted.offers.length > 0) {
      count(list, { kind: 'ask', gap: own, ...scripted });
      questionNext = scripted.text;
      return { facts: {}, action: null, say: join(reaction, scripted.text) };
    }
    // A question outside the checklist (to understand an answer, or an answer to theirs) is fine once in a row.
    const mayBeLoose =
      given.asks === null &&
      question !== undefined &&
      loose === 0 &&
      !finishedAsking(list) &&
      !nameFirst &&
      !ASKS_CALLS.test(question);
    const mayAsk = question === undefined || !ASKS_SECRET.test(question);
    if (mayAsk && (own !== undefined || mayBeLoose)) {
      if (own !== undefined && answerAt(list, own) === undefined)
        count(list, { kind: 'ask', gap: own, text: '', offers: [] });
      if (own !== undefined) aboutNext = own;
      looseNext = own === undefined ? loose + 1 : 0;
      const kept = spokenBefore.filter((one) => !asksSomething(one) || one === question).join(' ');
      const say = now.removed ? join(SECRET_LINE, question ?? '') : kept;
      if (say.trim() !== '' && (own === undefined || question !== undefined || !now.removed)) {
        questionNext = question ?? say;
        return { facts: {}, action: null, say: say.slice(0, SAY_MAX) };
      }
    }

    const move: Move = follows ?? nextMove(list);
    if (move.kind === 'done') {
      finished = true;
      return {
        facts: {},
        action: { type: 'end', reason: 'completed' },
        say: now.removed ? join(SECRET_LINE, FINISHED_LINE) : FINISHED_LINE,
      };
    }
    count(list, move);
    questionNext = move.text;
    if (move.kind !== 'read') return { facts: {}, action: null, say: join(reaction, move.text) };
    if (now.removed) {
      const whole = `${SECRET_LINE} ${move.text}`;
      if (whole.length <= SAY_MAX) return { facts: {}, action: null, say: whole };
      // Too long together: the warning now, and everything not agreed to is read again after it.
      list.pending = [];
      questionNext = 'Shall we go on?';
      return { facts: {}, action: null, say: `${SECRET_LINE} ${questionNext}` };
    }
    // A correction starts with what changed, and a piece stays short: the model's reaction gives way.
    return {
      facts: {},
      action: null,
      say: join(follows === undefined ? reaction : '', move.text, READING_WORDS),
    };
  };

  const finishedAsking = (list: Checklist): boolean => gapsOf(list).length === 0;

  /** What code answers in place of the model, or undefined for an ordinary turn. */
  const fixedAnswer = (text: string): string | undefined => {
    if (now.removed) return undefined;
    const then = (first: string) => {
      const whole = `${first} ${lastQuestion}`.trim();
      return whole.length <= SAY_MAX ? whole : `${first} Shall we go on?`;
    };
    if (asksToWait(text)) {
      waitUntil = deps.clock.now() + WAIT_MS;
      return WAIT_LINE;
    }
    if (wasWaiting && saysBack(text)) return then(BACK_LINE);
    if (asksHowToStart(text)) return then(START_LINE);
    if (asksForAChange(text)) return then(CANNOT_LINE);
    return undefined;
  };

  const model = (llm: LlmAdapter): LlmAdapter => ({
    id: llm.id,
    ...(llm.model === undefined ? {} : { model: llm.model }),
    ...(llm.warm === undefined
      ? {}
      : { warm: (signal: AbortSignal) => (llm.warm as NonNullable<typeof llm.warm>)(signal) }),
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      const as = (value: TurnDecision, usage = { inputTokens: 0, outputTokens: 0 }): LlmResponse<T> => ({
        value: value as T,
        usage,
        finishReason: 'stop',
        model: llm.model ?? llm.id,
      });
      if (detectStopRequest(now.text)) {
        return as({ facts: {}, action: { type: 'end', reason: 'caller_request' }, say: STOPPED_LINE });
      }
      // Asked to wait, how setting up goes, or for a change the call cannot make: answered in fixed words,
      // and the question that was open stays open. Nothing is noted from it.
      const fixed = fixedAnswer(now.text);
      if (fixed !== undefined) {
        questionNext = lastQuestion;
        looseNext = loose;
        offeredNext = offered;
        aboutNext = about;
        unheard = unheard.filter((one) => one !== now.text);
        return as({ facts: {}, action: null, say: fixed });
      }
      if (gapTalk !== undefined) {
        working = structuredClone(committed);
        // What held a password or a code is not kept, and its question is asked again.
        if (!now.removed) gapTalk.answer(working, now.text);
        const next = gapTalk.question(working);
        finished = next === undefined;
        return as({
          facts: {},
          action: next === undefined ? { type: 'end', reason: 'caller_request' } : null,
          say: next ?? 'Thank you. That is all. Check the answers on the screen before callers may hear them.',
        });
      }
      const list = structuredClone(committed);
      looseNext = 0;
      offeredNext = [];
      aboutNext = undefined;
      finished = false;
      const context: ContentPart[] = [
        memoryPart(held(list)),
        systemNotice(notice(list)),
        // The engine's own notes (answer again in the right form, say it differently) and what was said.
        ...request.input.context.filter(
          (part) =>
            part.type === 'text' &&
            (part.origin === 'party' || (part.origin === 'system_notice' && !part.text.startsWith('No forward'))),
        ),
      ];
      const usage = { inputTokens: 0, outputTokens: 0 };
      let failure: unknown;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const answer = await llm.generate({
            ...request,
            input: buildModelInput(request.input.rules, context),
            schema: IntakeDecisionSchema,
            timeoutMs: Math.max(request.timeoutMs, MODEL_TIMEOUT_MS),
          });
          usage.inputTokens += answer.usage.inputTokens;
          usage.outputTokens += answer.usage.outputTokens;
          const parsed = IntakeDecisionSchema.safeParse(answer.value);
          if (!parsed.success) throw new LlmError('invalid_output', true, 'the interview answer had the wrong form');
          const decision = decide(list, parsed.data);
          working = list;
          failures = 0;
          return as(decision, usage);
        } catch (error) {
          failure = error;
          if (request.signal.aborted) throw error;
          if (!(error instanceof LlmError) || !error.retryable) break;
        }
      }
      failures += 1;
      if (failures > STUMBLES.length) throw failure;
      // What was just said is kept for the next model call, and the last question stands.
      const again = now.removed ? SECRET_LINE : STUMBLES[(failures - 1) % STUMBLES.length];
      questionNext = lastQuestion;
      looseNext = loose;
      offeredNext = offered;
      aboutNext = about;
      return as({ facts: {}, action: null, say: `${again} ${lastQuestion}`.trim().slice(0, SAY_MAX) }, usage);
    },
  });

  return {
    checklist: () => working,
    names: () => names(committed),
    waitingUntil: () => (waitUntil !== undefined && deps.clock.now() < waitUntil ? waitUntil : undefined),
    mask(turn) {
      const result = clean(turn);
      return result.removed ? result.text : undefined;
    },
    opening(announced) {
      if (gapTalk !== undefined) {
        const first = gapTalk.question(committed) ?? 'Every question has an answer already.';
        return announced === undefined ? first : `${announced} ${first}`;
      }
      const move = nextMove(committed);
      const question = move.kind === 'done' ? 'Is there anything you would like to change or add?' : move.text;
      count(committed, move);
      working = committed;
      lastQuestion = question;
      questionNext = question;
      return openingLine(question, {
        resumed: deps.resumed,
        known: committed.known !== undefined && committed.company.company_name !== undefined,
        ...(announced === undefined ? {} : { announced }),
      });
    },
    model,
    handler: (inner) =>
      async function* handle(turn, signal) {
        // The reply before this turn was said: what it noted and asked now stands.
        committed = working;
        if (deps.typed !== undefined) {
          const typed = await deps.typed().catch(() => []);
          if (typed.some(({ n }) => n > committed.typedSeen)) {
            committed = structuredClone(committed);
            takeTyped(committed, typed);
            working = committed;
          }
        }
        loose = looseNext;
        offered = offeredNext;
        about = aboutNext;
        lastQuestion = questionNext;
        now = clean(turn);
        // Whatever they say, they are there again.
        wasWaiting = waitUntil !== undefined;
        waitUntil = undefined;
        if (now.removed) committed.secretsRemoved += 1;
        const answeredBefore = working;
        if (now.text.trim() !== '') {
          said.push(now.text);
          unheard.push(now.text);
        }
        const safe: Turn = now.removed ? { ...turn, parts: [{ type: 'text', text: now.text, origin: 'party' }] } : turn;
        try {
          yield* inner(safe, signal);
        } finally {
          if (working !== answeredBefore) unheard = [];
          await deps
            .save(working, finished)
            .catch((error: unknown) => deps.warn?.(error, 'the interview could not be saved'));
        }
      },
  };
}
