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
  type Gap,
  gapsOf,
  isOwnItem,
  keyOf,
  toConfirm,
} from './checklist.js';
import { CHOICES, ITEM_IDS, ITEMS, OFFERS_DEFAULT } from './items.js';
import {
  FINISHED_LINE,
  openingLine,
  PAUSED_LINE,
  SECRET_LINE,
  STOPPED_LINE,
  STUMBLES,
  spoken,
  summaryOf,
} from './lines.js';
import { type Cleaned, type Expecting, withoutSecrets } from './secrets.js';

const MINUTE = 60_000;
/** After this long the questions that have a safe default are no longer asked, so the call ends in good time. */
export const WRAP_UP_AFTER_MS = 18 * MINUTE;
/** The longest reply, in characters: the engine's own cap on what one turn says. */
const SAY_MAX = 600;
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
  confirms: z.array(z.string().max(80)),
  asks: z.strictObject({ item: z.enum(ITEM_IDS), about: z.string().max(80), follow_up: z.boolean() }).nullable(),
  end: z.boolean(),
  say: z.string().max(2000),
});
export type IntakeDecision = z.infer<typeof IntakeDecisionSchema>;

export interface IntakeSessionDeps {
  checklist: Checklist;
  /** The interview was started before. */
  resumed: boolean;
  clock: { now(): number };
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
}

const partyText = (turn: Turn): string =>
  turn.parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join(' ');

const STOPS =
  /\b(?:good ?bye|bye|(?:have|need|got|gotta) (?:to )?(?:go|run|leave|jump)|gotta (?:go|run)|stop (?:here|now|there|for|this|the)|lets stop|pause|later|another (?:time|day)|tomorrow|hang up|leave it (?:there|here)|enough for (?:today|now)|out of time|finish (?:here|up)|call (?:you|me) back|pick (?:this|it) up|wrap (?:up|this up|it up))\b/;
const YES =
  /^(?:(?:um|uh|oh|well|ok|okay|so|and) )*(?:yes|yeah|yep|yup|correct|right|exactly|perfect|great|lovely|sounds (?:good|right|great|fine|perfect)|thats (?:right|it|correct|fine|good|perfect|great)|looks good|spot on|all good|good|fine|sure|absolutely|ok|okay|works for me)\b/;
const HEDGE = /\b(?:but|except|change|actually|although|though|not|no|instead|only|also|add|wait)\b/;
/** A plain yes: agreement and nothing else. */
export const isPlainYes = (text: string): boolean => {
  const said = plain(text);
  return YES.test(said) && !HEDGE.test(said) && said.split(' ').length <= 12;
};
/** A question the interview never asks, whatever the model writes. */
const ASKS_SECRET = /\b(?:pass ?(?:word|code|phrase)|pin|api key|card number|security code)s?\b/i;

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((one) => one.trim())
    .filter(Boolean);
const asksSomething = (sentence: string): boolean => /\?["')\]]*$/.test(sentence);

/** What is said next when code decides it. */
type Move =
  | { kind: 'ask'; gap: Gap; text: string; offers: boolean }
  | { kind: 'read'; id: string; text: string }
  | { kind: 'done' };

export function createIntakeSession(deps: IntakeSessionDeps): IntakeSession {
  const startedAt = deps.clock.now();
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
  /** The default the last reply offered, and the question it ended with. */
  let offered: Gap | undefined;
  let offeredNext: Gap | undefined;
  let lastQuestion = '';
  let questionNext = '';
  let now: Cleaned = { text: '', removed: false, next: undefined };
  const cleaned = new WeakMap<Turn, Cleaned>();

  // An item asked about in a call that dropped was never refused: it is asked again from the start.
  for (const gap of gapsOf(committed)) delete committed.asked[keyOf(gap)];
  if (committed.company.other === undefined) delete committed.asked.other;
  for (const one of committed.receptionists) {
    one.readBack = false;
    if (!one.confirmed) one.readings = 0;
  }

  const clean = (turn: Turn): Cleaned => {
    const seen = cleaned.get(turn);
    if (seen !== undefined) return seen;
    const result = withoutSecrets(partyText(turn), expecting);
    expecting = result.next;
    cleaned.set(turn, result);
    return result;
  };

  const timeUp = (): boolean => deps.clock.now() - startedAt >= WRAP_UP_AFTER_MS;

  const nextMove = (list: Checklist): Move => {
    for (;;) {
      const gap = gapsOf(list)[0];
      if (gap === undefined) break;
      const asked = list.asked[keyOf(gap)] ?? 0;
      const item = ITEMS[gap.item];
      if (asked >= 2 || (timeUp() && item.needed !== true)) {
        assume(list, gap);
        continue;
      }
      const one = active(list).find(({ id }) => id === gap.about);
      const text = (asked === 0 ? item.ask : item.again).replace('{who}', one ? spoken(one) : 'your receptionist');
      return { kind: 'ask', gap, text, offers: asked > 0 && OFFERS_DEFAULT.has(gap.item) };
    }
    const one = toConfirm(list);
    if (one !== undefined) return { kind: 'read', id: one.id, text: summaryOf(list, one, one.readings > 0) };
    if (list.company.other === undefined && (list.asked.other ?? 0) === 0) {
      return { kind: 'ask', gap: { item: 'other', about: COMPANY }, text: ITEMS.other.ask, offers: false };
    }
    return { kind: 'done' };
  };

  /** Counts what is about to be said. */
  const count = (list: Checklist, move: Move): void => {
    if (move.kind === 'ask') list.asked[keyOf(move.gap)] = (list.asked[keyOf(move.gap)] ?? 0) + 1;
    if (move.kind !== 'read') return;
    const one = active(list).find(({ id }) => id === move.id);
    if (one === undefined) return;
    one.readings += 1;
    one.readBack = true;
  };

  const notice = (list: Checklist): string => {
    const open = gapsOf(list);
    const lines = open.slice(0, 6).map((gap) => {
      const { about, fallback } = ITEMS[gap.item];
      const whose = gap.about === COMPANY ? '' : ` for ${gap.about}`;
      return `- ${gap.item}${whose}: ${about}. If they are unsure, suggest: ${fallback}.`;
    });
    const read = active(list).filter((one) => one.readBack && !one.confirmed);
    return [
      open.length === 0
        ? 'Nothing is missing. The summaries are read out for you: only react, set asks to null and ask nothing.'
        : `Open items, in order:\n${lines.join('\n')}`,
      ...(open.length > 6 ? [`After those: ${open.slice(6).map(keyOf).join(', ')}.`] : []),
      `Receptionist ids: ${
        active(list)
          .map(({ id }) => id)
          .join(', ') || 'none yet'
      }.`,
      ...(read.length === 0 ? [] : [`Just read out, waiting for their yes or a correction: ${read[0]?.id}.`]),
      ...(timeUp() ? ['The time is nearly over: keep it very short.'] : []),
    ].join('\n');
  };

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
      if (!asks.follow_up || !noted.has(key) || list.followed.includes(key)) return undefined;
      list.followed.push(key);
      return gap;
    }
    if ((list.asked[key] ?? 0) >= 2 || (timeUp() && ITEMS[gap.item].needed !== true)) return undefined;
    return gap;
  };

  /** Turns the model's answer into the engine's, writing what it changes into `list`. */
  const decide = (list: Checklist, given: IntakeDecision): TurnDecision => {
    const text = now.text;
    const read = active(list).filter((one) => one.readBack && !one.confirmed);
    const noted = applyNotes(list, given, said);
    // A plain yes to an offered default takes it, also when the model did not write it down.
    if (offered !== undefined && answerAt(list, offered) === undefined && isPlainYes(text)) assume(list, offered, text);
    for (const one of read) {
      const changed = !one.readBack;
      if (given.confirms.includes(one.id) || (!changed && isPlainYes(text))) {
        one.confirmed = true;
        one.readBack = true;
      }
    }

    const spokenBefore = sentences(withoutSecrets(given.say.replace(/\s+/g, ' ').trim()).text);
    const reaction = now.removed ? SECRET_LINE : spokenBefore.filter((one) => !asksSomething(one)).join(' ');
    const join = (first: string, then: string): string => {
      const whole = `${first} ${then}`.trim();
      return whole.length <= SAY_MAX ? whole : then.slice(0, SAY_MAX);
    };

    if (given.end && STOPS.test(plain(text))) {
      const left = nextMove(list);
      if (left.kind !== 'done')
        return { facts: {}, action: { type: 'end', reason: 'caller_request' }, say: PAUSED_LINE };
    }

    const questions = spokenBefore.filter(asksSomething);
    const question = questions.at(-1);
    const own = allowed(list, given.asks, noted);
    // A question outside the checklist (to understand an answer, or an answer to theirs) is fine once in a row.
    const mayBeLoose = given.asks === null && question !== undefined && loose === 0 && !finishedAsking(list);
    const mayAsk = question === undefined || !ASKS_SECRET.test(question);
    if (mayAsk && (own !== undefined || mayBeLoose)) {
      if (own !== undefined && answerAt(list, own) === undefined)
        count(list, { kind: 'ask', gap: own, text: '', offers: false });
      looseNext = own === undefined ? loose + 1 : 0;
      const kept = spokenBefore.filter((one) => !asksSomething(one) || one === question).join(' ');
      const say = now.removed ? join(SECRET_LINE, question ?? '') : kept;
      if (say.trim() !== '' && (own === undefined || question !== undefined || !now.removed)) {
        questionNext = question ?? say;
        return { facts: {}, action: null, say: say.slice(0, SAY_MAX) };
      }
    }

    const move = nextMove(list);
    if (move.kind === 'done') {
      finished = true;
      return {
        facts: {},
        action: { type: 'end', reason: 'completed' },
        say: now.removed ? join(SECRET_LINE, FINISHED_LINE) : FINISHED_LINE,
      };
    }
    count(list, move);
    offeredNext = move.kind === 'ask' && move.offers ? move.gap : undefined;
    questionNext = move.text;
    return { facts: {}, action: null, say: join(reaction, move.text) };
  };

  const finishedAsking = (list: Checklist): boolean => gapsOf(list).length === 0;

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
      const list = structuredClone(committed);
      looseNext = 0;
      offeredNext = undefined;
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
      return as({ facts: {}, action: null, say: `${again} ${lastQuestion}`.trim().slice(0, SAY_MAX) }, usage);
    },
  });

  return {
    checklist: () => working,
    mask(turn) {
      const result = clean(turn);
      return result.removed ? result.text : undefined;
    },
    opening(announced) {
      const move = nextMove(committed);
      const question = move.kind === 'done' ? 'Is there anything you would like to change or add?' : move.text;
      count(committed, move);
      working = committed;
      lastQuestion = question;
      questionNext = question;
      return openingLine(question, { resumed: deps.resumed, ...(announced === undefined ? {} : { announced }) });
    },
    model,
    handler: (inner) =>
      async function* handle(turn, signal) {
        // The reply before this turn was said: what it noted and asked now stands.
        committed = working;
        loose = looseNext;
        offered = offeredNext;
        lastQuestion = questionNext;
        now = clean(turn);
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
