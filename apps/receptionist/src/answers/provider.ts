// Answers from public knowledge (memory and rules plan 4.6, D19, D38): on each turn, code looks up
// the caller's words in authorised knowledge and adds what it finds to the model's context as data.
// The model gets no search tool. Only the public
// reader and scoped level search can supply entries here.
//
// Three switches are read again on every turn, in code: the level, `may_respond` and the `answers`
// block. With one of them off no knowledge is added, whatever the rules text says. The one exception is
// a practice conversation on the operator's own Talk page (PANT-3461): nobody outside can reach it, so it
// answers as it will once a person switched answering on, which turns on all three (PANT-3553).

import { type ContentPart, memoryPart, type Turn } from '@cardea/conversation';
import type { PublicEntry, PublicKnowledgeReader } from '@cardea/conversation/public';
import type { AnswerEntry, LevelSearch } from '../knowledge/public-knowledge.js';
import { bestMatches, byRelevance } from '../knowledge/relevance.js';
import { ANSWERS_BLOCK, type AnswerRules, answerRulesOf, DEFAULT_ANSWER_RULES, type WhenUnknown } from './rules.js';

/** The most of a caller's turn that is looked up. */
export const QUERY_MAX_CHARS = 300;
/** The most knowledge one turn may bring into the context. */
export const ANSWERS_MAX_CHARS = 2000;

/** What the provider needs of the settings document; anything else in it is not looked at. */
export interface AnswerSettings {
  level?: unknown;
  response_rules?: unknown;
}

export interface AnswersDeps {
  levelSearch?: LevelSearch;
  publicKnowledge: Pick<Required<PublicKnowledgeReader>, 'list'>;
  /** The settings as stored now. A read that fails answers nothing. */
  settings(): Promise<AnswerSettings>;
}

/** What one conversation needs to know about answering, read as it starts. */
export interface AnswersAtStart {
  /** Set when answering is on: what to do with a question the knowledge does not answer. */
  answering?: { whenUnknown: WhenUnknown };
  /** Phrases no reply may hold, whether or not answering is on. */
  neverSay: readonly string[];
}

/** How one conversation is held. */
export interface AnswersMode {
  /** The signed-in operator plays the caller: answer as if answering were on. Never set for a caller. */
  practice?: boolean;
  /** Told each public entry the turn is given, so that the guard lets a reply repeat it (never a level's entry). */
  release?: (text: string) => void;
}

export interface AnswersProvider {
  atStart(mode?: AnswersMode): Promise<AnswersAtStart>;
  /** The knowledge for one turn, as `memory` parts; empty when answering is off or nothing matches. */
  context(turn: Turn, protect?: (text: string) => void, mode?: AnswersMode): Promise<readonly ContentPart[]>;
  /**
   * Everything the receptionist may read about the operator, best match for the turn first, for the deep
   * thinker behind the front model (PANT-3537). The same switches, levels and protection as `context`; it is
   * only more of it, and it never goes to the front model.
   */
  everything?(turn: Turn, protect?: (text: string) => void, mode?: AnswersMode): Promise<readonly ContentPart[]>;
  /** Every public entry, for code to look a name up in (PANT-4274). Never given to a model from here. */
  publicTexts?(): Promise<readonly string[]>;
}

/** The most knowledge the deep thinker reads at once. */
export const EVERYTHING_MAX_CHARS = 16_000;

/** The block, when all three switches are on (or this is practice) and it names a kind. */
function activeRules(settings: AnswerSettings, { practice = false }: AnswersMode = {}): AnswerRules | undefined {
  const { response_rules: rules } = settings;
  if (typeof rules !== 'object' || rules === null) return undefined;
  const answers = answerRulesOf(rules);
  if (practice) {
    // A block that names no kind was left off by setup; one this build cannot read answers nothing.
    if (answers === undefined && Object.hasOwn(rules, ANSWERS_BLOCK)) return undefined;
    return answers !== undefined && answers.sources.length > 0
      ? answers
      : { ...DEFAULT_ANSWER_RULES, ...answers, sources: DEFAULT_ANSWER_RULES.sources };
  }
  if (settings.level !== 'responding' || (rules as Record<string, unknown>).may_respond !== true) return undefined;
  return answers === undefined || answers.sources.length === 0 ? undefined : answers;
}

/**
 * Words that say nothing about the subject of a question. The search matches any word, so without
 * this "what are your…" would find every entry that holds "your".
 */
const COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    'a about am an and any are as at be been but by can could did do does for from get got had has have hello hi how i if ' +
    'in is it its just know like me my need no not of ok okay on one or our please so some tell thank thanks that the ' +
    'their them then there these they this to us want was we were what when where which who why will with would yes you your'
  ).split(' '),
);

/** Said around a question without naming a subject: "so what do you guys actually do?" */
const FILLER_WORDS: ReadonlySet<string> = new Set(
  'actually basically exactly folks guys hey really uh um well'.split(' '),
);

/** Generic words that can appear in an elliptical follow-up without naming a new topic. */
const FOLLOW_UP_WORDS: ReadonlySet<string> = new Set(
  (
    'also anything available cool cost costs detail details else explain find free give great include included info ' +
    'information interesting long more much nice offer option options possible share show something sound sounds ' +
    'start started sure thing things too try use work works'
  ).split(' '),
);

const FOLLOW_UP_MAX_WORDS = 12;

const ACKNOWLEDGEMENT_ONLY =
  /^(?:(?:mm+|uh+|um+|oh|ah|well|yeah|yep|yes|no|nope|nah|ok|okay|alright|all right|sure|great|nice|cool|awesome|perfect|got it|sounds good|fair enough|understood|makes sense|thank you|thanks|appreciate it|talk soon|take care|bye|goodbye|see you|have a (?:good|great|nice) (?:day|one)|that(?:'s| is) (?:all|it|great|good|helpful))[\s,.!?-]*)+$/i;

const NEGATIVE_DECLINE =
  /^(?:no|nope|nah)\b|\b(?:do not|does not|would not|will not|cannot)\s+(?:want|need|like|think|use|try|get)\b|\bnot interested\b|\bno thanks?\b/i;

const FOLLOW_UP_CUE =
  /\b(?:can|could|may|would)\s+(?:i|we|you)\b|\b(?:how|what|where|when|is|are|does|do)\s+(?:does|do|is|are|can|could|would|did|it|that|this|they|those|else|much|long|to)\b|\b(?:tell|explain|show|share|give)\s+(?:me|us)\s+(?:more|about)\b|\b(?:more|else)\s+(?:about|on|details?|info|information)\b|\b(?:get|try|use|have|want|need|would\s+like)\s+(?:one|it|that|this|them|those)\b|\bwhat\s+else\b/i;

const CONTRACTIONS: readonly (readonly [RegExp, string])[] = [
  [/\b(what|how|where|when|who|that|it|there)'s\b/gi, '$1 is'],
  [/\b(i|we|you|they)'d\b/gi, '$1 would'],
  [/\b(i|we|you|they)'ll\b/gi, '$1 will'],
  [/\b(we|you|they)'re\b/gi, '$1 are'],
  [/\b(i|we|you|they)'ve\b/gi, '$1 have'],
  [/\bi'm\b/gi, 'i am'],
  [/\bcan't\b/gi, 'cannot'],
  [/\bwon't\b/gi, 'will not'],
  [/\b(do|does|did|would|could|should|is|are)n't\b/gi, '$1 not'],
];

function expandContractions(text: string): string {
  let out = text;
  for (const [pattern, replacement] of CONTRACTIONS) out = out.replace(pattern, replacement);
  return out;
}

/**
 * True for a short elliptical follow-up question or request ("Can I get one?", "How does that work?",
 * "What's included?", "I'd like one.") whose content words are empty or only generic follow-up words,
 * and strictly false for bare acknowledgements, closings, polite rejections or unrelated topics.
 */
export function isShortFollowUp(text: string): boolean {
  const clean = text.normalize('NFKC').replace(/’/g, "'").trim();
  if (clean === '') return false;
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > FOLLOW_UP_MAX_WORDS) return false;
  if (ACKNOWLEDGEMENT_ONLY.test(clean)) return false;
  const expanded = expandContractions(clean);
  if (NEGATIVE_DECLINE.test(expanded)) return false;
  if (!FOLLOW_UP_CUE.test(expanded)) return false;
  const words = (expanded.slice(0, QUERY_MAX_CHARS).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => !COMMON_WORDS.has(word.toLowerCase()),
  );
  return words.every((word) => {
    const lower = word.toLowerCase();
    return FILLER_WORDS.has(lower) || FOLLOW_UP_WORDS.has(lower);
  });
}

/** Which kinds say most about the operator as a whole, first. */
const OVERVIEW_ORDER: readonly string[] = ['info', 'offer', 'faq'];

/**
 * True for a question about the operator that names no subject, such as "what do you do?". It holds
 * only common words, so a search finds nothing, and yet it is what most people ask first (PANT-3284).
 */
export function asksForOverview(turn: Turn): boolean {
  const said = turn.parts
    .map((part) => (part.type === 'text' && part.origin === 'party' ? part.text : ''))
    .join(' ')
    .slice(0, QUERY_MAX_CHARS)
    .toLowerCase();
  const subject = searchWords(turn)
    .split(' ')
    .filter((word) => word !== '' && !FILLER_WORDS.has(word.toLowerCase()));
  if (subject.length > 0) return false;
  const asked = said.replace(/\bhow are you\b/g, ' ');
  return /\b(what|who|how|tell)\b/.test(asked) && /\b(you|your|they|this)\b/.test(asked);
}

/** An entry that calls itself "About …" first, then the kinds in order; equal places keep the order they came in. */
const overviewOrder = (entries: readonly PublicEntry[]): readonly PublicEntry[] => {
  const place = (entry: PublicEntry): number =>
    (/\babout\b/i.test(entry.title) ? 0 : OVERVIEW_ORDER.length) + OVERVIEW_ORDER.indexOf(entry.kind);
  return [...entries].sort((a, b) => place(a) - place(b));
};

/** True when the stored settings let the receptionist answer callers. */
export const isAnswering = (settings: AnswerSettings): boolean => activeRules(settings) !== undefined;

/** The caller's latest words as plain search words; empty when they name no subject. */
export function searchWords(turn: Turn): string {
  const said = turn.parts
    .map((part) => (part.type === 'text' && part.origin === 'party' ? part.text : ''))
    .join(' ')
    .slice(0, QUERY_MAX_CHARS);
  return (said.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !COMMON_WORDS.has(word.toLowerCase())).join(' ');
}

/** One entry as the model sees it: data, in a `memory` part the rules text names. */
const ENTRY_PREFIX = 'knowledge entry: ';
export const knowledgeText = (entry: Pick<PublicEntry, 'title' | 'body'>): string =>
  `${ENTRY_PREFIX}${entry.title}\n${entry.body}`;

export function createAnswersProvider(deps: AnswersDeps): AnswersProvider {
  /** Entries as parts, within a number of entries and characters; a confidential one is protected first. */
  const partsOf = (
    entries: readonly AnswerEntry[],
    open: readonly PublicEntry[],
    rules: AnswerRules,
    most: { entries: number; chars: number },
    protect?: (text: string) => void,
    release?: (text: string) => void,
  ): ContentPart[] => {
    const parts: ContentPart[] = [];
    let left = most.chars;
    for (const entry of entries) {
      if (parts.length >= most.entries || left <= 0) break;
      if (!(rules.sources as readonly string[]).includes(entry.kind)) continue;
      const text = knowledgeText(entry).slice(0, left);
      if (entry.confidential) {
        if (!protect) continue;
        protect(entry.title);
        const body = text.split('\n').slice(1).join('\n');
        if (body) protect(body);
      } else if (open.includes(entry)) {
        const supplied = text.slice(ENTRY_PREFIX.length);
        if (supplied) release?.(supplied);
      }
      left -= text.length;
      parts.push(memoryPart(text));
    }
    return parts;
  };
  const stored = async (): Promise<AnswerSettings> => {
    try {
      return await deps.settings();
    } catch {
      return {};
    }
  };
  return Object.freeze({
    async atStart(mode?: AnswersMode) {
      // Read without the catch above: a conversation whose never-say list cannot be read does not start.
      const settings = await deps.settings();
      const active = activeRules(settings, mode);
      return Object.freeze({
        ...(active === undefined ? {} : { answering: Object.freeze({ whenUnknown: active.when_unknown }) }),
        neverSay: Object.freeze([...(answerRulesOf(settings.response_rules)?.never_say ?? [])]),
      });
    },
    async context(turn: Turn, protect?: (text: string) => void, mode?: AnswersMode) {
      const rules = activeRules(await stored(), mode);
      if (rules === undefined) return [];
      const overview = asksForOverview(turn);
      const words = searchWords(turn);
      if (words === '' && !overview) return [];
      // Best match first across every source, so generic entries cannot take the few places before the
      // entries that answer the question (PANT-2678). The whole list is matched, not a word search over it:
      // callers use their own words for what an entry says (PANT-3762).
      const open: readonly PublicEntry[] = await deps.publicKnowledge.list();
      const found: readonly AnswerEntry[] = overview
        ? overviewOrder(open)
        : bestMatches<AnswerEntry>(words, [...open, ...((await deps.levelSearch?.(words, turn.contact)) ?? [])]);
      const most = { entries: rules.max_entries_per_turn, chars: ANSWERS_MAX_CHARS };
      return partsOf(found, open, rules, most, protect, mode?.release);
    },
    async publicTexts() {
      return (await deps.publicKnowledge.list()).map((entry) => `${entry.title}. ${entry.body}`);
    },
    async everything(turn: Turn, protect?: (text: string) => void, mode?: AnswersMode) {
      const rules = activeRules(await stored(), mode);
      if (rules === undefined) return [];
      const open = await deps.publicKnowledge.list();
      const all: readonly AnswerEntry[] = [...open, ...((await deps.levelSearch?.(undefined, turn.contact)) ?? [])];
      const most = { entries: Number.POSITIVE_INFINITY, chars: EVERYTHING_MAX_CHARS };
      return partsOf(byRelevance(searchWords(turn), all), open, rules, most, protect, mode?.release);
    },
  });
}
