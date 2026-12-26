// Background jobs (PANT-3537, D129): the one shape of work the front model hands to somebody slower while
// the conversation goes on. A job has a kind, an input, a deadline and, when it is done, a result with the
// sources the code attached. What the front sees of it is its state, and the result as `origin: "brain"`
// data: never a rule, and never words the other party hears as they are (D38).
//
// The desk (`brain.ts`) starts jobs, keeps their deadlines and their budget, and decides what the front is
// shown. A kind only says how the work is done. Two kinds exist, both one call to the deep model without
// tools: `answer` (one question the front handed over) and `prepare` (notes for the talk: what to ask next,
// what to say). Another kind of work, such as looking up a company, is another `JobRunner` on the same desk.
import { z } from 'zod';
import type { HistoryMessage, LlmAdapter, LlmRequest, LlmResponse } from '../llm.js';
import { brainPart, memoryPart } from '../parts.js';
import type { TrustedRules } from '../rules.js';
import type { NoToolsMarker } from '../trust/no-tools.js';
import type { ContentPart, Turn } from '../turn.js';
import { buildModelInput, systemNotice } from './model-input.js';

export type JobKind = 'answer' | 'prepare';

/** What a job is given. The question, the subject and the details are untrusted text. */
export interface JobInput {
  readonly question: string;
  /** The company or subject the work is for, when the front named one. */
  readonly subject?: string;
  /** What the other party added while the job was open. */
  readonly details: readonly string[];
  readonly turn: Turn;
  /** What the front saw from memory and the context hooks on the turn that started it. */
  readonly seen: readonly ContentPart[];
  readonly history: readonly HistoryMessage[];
}

/** What a job brings back. The text is model output (or outside text): data for the front. */
export interface JobResult {
  /** The work found what it was asked for; for notes, enough is known to give the reply now. */
  readonly found: boolean;
  readonly text: string;
  /** Where it came from, attached by code: the first line of each source the runner was given and used. */
  readonly sources: readonly string[];
  /** For notes: the considered reply alone, to tell when the front gave it. */
  readonly reply?: string;
}

export interface JobRun {
  readonly signal: AbortSignal;
  /** Milliseconds left until the job's deadline, on the conversation's clock. */
  timeLeft(): number;
}

/** How one kind of job is done. It throws, or answers undefined, when it could not be. */
export interface JobRunner {
  readonly kind: JobKind;
  /** Its result is about one company or subject, and is set aside when that turns out to be another one. */
  readonly ofSubject: boolean;
  run(input: JobInput, run: JobRun): Promise<JobResult | undefined>;
}

/** The most characters the context hook may bring into one job, all its parts together. */
export const BRAIN_CONTEXT_MAX_CHARS = 24_000;

/** The most characters of one answer. */
export const THOUGHT_ANSWER_MAX_CHARS = 600;

/** Caps on prepared notes. */
export const NOTES_CAPS = Object.freeze({ questions: 3, question: 200, reply: 700, avoid: 300, sources: 6 });

/** What the brain answers: whether what it was given answers the question, and the answer or what is missing. */
export interface BrainAnswer {
  found: boolean;
  answer: string;
}

export const BrainAnswerSchema: z.ZodType<BrainAnswer> = z.strictObject({
  found: z.boolean().meta({ description: 'True when the notes and the conversation answer the question.' }),
  answer: z
    .string()
    .max(THOUGHT_ANSWER_MAX_CHARS)
    .meta({ description: 'The answer in at most three sentences, or briefly what is missing.' }),
});

/** What the brain prepares: what to ask, what to say, what to leave out, and whether it is time to say it. */
export interface PreparedNotes {
  /** What the other party is after, in a few words. */
  about: string;
  /** Questions worth asking next, most useful first; none already answered. */
  ask: string[];
  /** The shape of a considered reply. */
  reply: string;
  avoid: string;
  /** Enough is known to give the reply now. */
  enough: boolean;
  /** The numbers of the sources used. */
  sources: number[];
}

// No `max` a model can break by a word: the texts are cut to `NOTES_CAPS` in code instead.
export const PreparedNotesSchema: z.ZodType<PreparedNotes> = z.strictObject({
  about: z.string().meta({ description: 'What the other party is after, in a few words.' }),
  ask: z.array(z.string()).meta({
    description:
      'At most three questions worth asking next, the most useful first, each one short spoken question. Leave out everything they already answered or were asked. Empty when enough is known.',
  }),
  reply: z.string().meta({
    description:
      'What to say about it, in at most three spoken sentences: a view with its reason, and what happens next. Only what the sources and the conversation support.',
  }),
  avoid: z.string().meta({ description: 'What not to say or promise here, in one sentence; may be empty.' }),
  enough: z.boolean().meta({
    description:
      'True when the reply can be given now: two or three questions that matter were answered, or they are in a hurry, ask for the answer again, or will not answer. More than three questions is an interrogation.',
  }),
  sources: z.array(z.number().int()).meta({ description: 'The numbers of the sources the reply rests on.' }),
});

/** The brain's own task for one question, as a notice in the call: the engine's words. */
export const BRAIN_TASK_NOTICE =
  'You are thinking in the background for a conversation that is still going on. Work out the answer to the question in the thought part, using only the memory and the conversation given here. Your answer is a note for the receptionist, never read out as it is. If nothing here answers it, set found to false and say briefly what is missing. Answer in at most three sentences.';

/** The brain's own task for notes: the engine's words. */
export const PREPARE_TASK_NOTICE =
  'You are thinking in the background for a conversation that is still going on. A quicker colleague is talking; you prepare that colleague. You never speak to the other party yourself. Read the conversation and the sources, then work out: what the other party really wants; which few questions would change what a sensible person says about it; and what to say about it once those are answered. Think about what is in it for each side, what is unclear, and what somebody careful would want to know first (who pays, for what exactly, for how long, on which terms). Give a real view with its reason: what sounds good about it, what gives pause, what would have to be true for it to make sense. That view comes first and takes up most of the reply; a reply that only says it will be passed on, or lists what you cannot do, is a bad reply. Never accept, agree to or commit to anything: the reply ends by saying that a person decides and what happens next, once and briefly. Never invent facts, figures or terms. What the receptionist already said in the conversation is said: prepare only what is new, and when nothing is left but the next step or how to reach them, prepare just that. If they want something simple or urgent, prepare no questions beyond what is needed to help. Never put how to reach them among the questions; your colleague asks that.';

const NO_TOOLS: NoToolsMarker = Object.freeze({ __noTools: true });

/** The context hook's parts a job may use: text of origin `memory`, whole, within the budget. */
export function jobContext(given: unknown): ContentPart[] {
  if (!Array.isArray(given)) return [];
  const kept: ContentPart[] = [];
  let left = BRAIN_CONTEXT_MAX_CHARS;
  for (const part of given as (ContentPart | undefined)[]) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || part.origin !== 'memory') continue;
    if (part.text.length > left) continue;
    left -= part.text.length;
    kept.push(memoryPart(part.text));
  }
  return kept;
}

/** What the runners that call the deep model need. */
export interface ModelRunnerDeps {
  llm: LlmAdapter;
  rules: () => TrustedRules;
  maxOutputTokens: number;
  thinking?: LlmRequest<unknown>['thinking'];
  context?: (question: string, turn: Turn) => Promise<readonly ContentPart[]>;
  /** Counts a call's usage against the desk's own budget. */
  charge: (usage: LlmResponse<unknown>['usage']) => void;
}

const clip = (text: string, max: number): string => text.replace(/\s+/g, ' ').trim().slice(0, max);
const partText = (part: ContentPart): string => (part.type === 'text' ? part.text : '');

async function moreContext(deps: ModelRunnerDeps, input: JobInput): Promise<ContentPart[]> {
  if (!deps.context) return [];
  try {
    const seen = new Set(input.seen.map(partText));
    const more = jobContext(await deps.context([input.question, ...input.details].join('\n'), input.turn));
    return more.filter((part) => !seen.has(partText(part)));
  } catch {
    return []; // Nothing is added: the brain thinks with what the front saw.
  }
}

async function call<T>(
  deps: ModelRunnerDeps,
  input: JobInput,
  run: JobRun,
  schema: z.ZodType<T>,
  context: ContentPart[],
): Promise<T | undefined> {
  const ask = (timeoutMs: number) =>
    deps.llm.generate({
      input: buildModelInput(deps.rules(), context),
      history: input.history,
      schema,
      maxOutputTokens: deps.maxOutputTokens,
      timeoutMs: Math.max(1, timeoutMs),
      signal: run.signal,
      noTools: NO_TOOLS,
      ...(deps.thinking === undefined ? {} : { thinking: deps.thinking }),
    });
  // One call in ten never came back in the talks measured (PANT-3537), while the others took a third of the
  // deadline: a call that failed or is late by half of it is made once more in the time that is left.
  const half = Math.ceil(run.timeLeft() / 2);
  const response = await ask(half).catch((error: unknown) => {
    if (run.signal.aborted || run.timeLeft() < half / 2) throw error;
    return ask(run.timeLeft());
  });
  deps.charge(response.usage);
  // Parsed again here: an adapter's word that the value passed the schema is not enough.
  const parsed = schema.safeParse(response.value);
  return parsed.success ? parsed.data : undefined;
}

const details = (input: JobInput): ContentPart[] =>
  input.details.map((text) => ({ type: 'text' as const, text, origin: 'party' as const }));

/** One question the front handed over. */
export function answerRunner(deps: ModelRunnerDeps): JobRunner {
  return Object.freeze({
    kind: 'answer' as const,
    ofSubject: false,
    async run(input: JobInput, run: JobRun): Promise<JobResult | undefined> {
      const extra = await moreContext(deps, input);
      if (run.signal.aborted) return undefined;
      const answer = await call(deps, input, run, BrainAnswerSchema, [
        systemNotice(BRAIN_TASK_NOTICE),
        ...input.seen,
        ...extra,
        brainPart(`Question: ${input.question}`),
        ...details(input),
      ]);
      const text = answer?.answer.trim();
      return !answer || !text ? undefined : Object.freeze({ found: answer.found, text, sources: Object.freeze([]) });
    },
  });
}

/** Notes for the talk: what to ask next, what to say, and whether it is time to say it. */
export function prepareRunner(deps: ModelRunnerDeps): JobRunner {
  return Object.freeze({
    kind: 'prepare' as const,
    ofSubject: true,
    async run(input: JobInput, run: JobRun): Promise<JobResult | undefined> {
      const given = [...input.seen, ...(await moreContext(deps, input))].filter((part) => part.origin === 'memory');
      if (run.signal.aborted) return undefined;
      const notes = await call(deps, input, run, PreparedNotesSchema, [
        systemNotice(PREPARE_TASK_NOTICE),
        ...given.map((part, index) => memoryPart(`Source ${index + 1}. ${partText(part)}`)),
        ...(input.subject === undefined ? [] : [brainPart(`Now about: ${input.subject}`)]),
        ...details(input),
      ]);
      const reply = notes === undefined ? '' : clip(notes.reply, NOTES_CAPS.reply);
      if (notes === undefined || reply === '') return undefined;
      const ask = notes.ask
        .map((question) => clip(question, NOTES_CAPS.question))
        .filter((question) => question !== '')
        .slice(0, NOTES_CAPS.questions);
      const avoid = clip(notes.avoid, NOTES_CAPS.avoid);
      const used = [...new Set(notes.sources)].flatMap((number) => {
        const part = given[number - 1];
        return part === undefined ? [] : [clip(partText(part).split('\n')[0] ?? '', 80)];
      });
      return Object.freeze({
        found: notes.enough || ask.length === 0,
        text: [
          `What they are after: ${clip(notes.about, NOTES_CAPS.question)}`,
          ...ask.map((question, index) => `Question ${index + 1}: ${question}`),
          `What to say about it: ${reply}`,
          ...(avoid === '' ? [] : [`Do not: ${avoid}`]),
        ].join('\n'),
        sources: Object.freeze(used.slice(0, NOTES_CAPS.sources)),
        reply,
      });
    },
  });
}

const contentWords = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((word) => word.slice(0, 6)));

/**
 * Whether `said` gave the considered reply: enough of the reply's own words are in it. The front says it in its
 * own words, and what a quick model reports about itself is not enough to go by.
 */
export function gaveReply(said: string, reply: string): boolean {
  const wanted = contentWords(reply);
  if (wanted.size === 0) return false;
  const heard = contentWords(said);
  let shared = 0;
  for (const word of wanted) if (heard.has(word)) shared += 1;
  return shared >= 5 && shared / wanted.size >= 0.3;
}

const FIGURE =
  /\d|%|\b(?:per ?cent|percentage|commission|half|quarter|price|budget|rate|fee|dollars?|euros?|pounds?)\b/i;
const OFFER =
  /\b(?:offer(?:ing)?|deal|partner(?:s|ship)?|proposal|propose|quote|contract|invest(?:ment|or)?|collaborat\w*|refer(?:ral|rals)?|resell\w*|opportunity|discount|cut of|share of|work together)\b/i;
const HARD =
  /\b(?:why|how (?:do|does|did|would|can|could|long|much|many)|what (?:if|about|do|does|would|kind|sort|exactly)|which|difference|compare|recommend|explain|can you|could you|do you|are you able)\b/i;

/**
 * Whether what the other party said is worth preparing for, decided in code: an offer or a figure, a
 * question that is more than small talk, or a turn for which memory or knowledge was found.
 */
export function worthPreparing(said: string, seen: readonly ContentPart[]): boolean {
  const words = said.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  if (words < 4) return false;
  if (OFFER.test(said)) return true;
  if (FIGURE.test(said) && words >= 6) return true;
  if ((said.includes('?') || HARD.test(said)) && words >= 6) return true;
  return seen.some((part) => part.origin === 'memory');
}
