// Whether a stated answer plausibly answers its question (PANT-2730). `isStated` proves the caller said
// the words; it does not prove the words answer what was asked. A model that records the caller's claim
// "I am a friend of the owner" as the name and "the owner" as the company would fill the required
// questions with a claim, and the gate would put the caller through. This check is code, not the model
// (D38): a few short named word lists, no model call. An answer that fails it is not kept, so the gate
// asks the question again or the call ends with a message.
//
// It turns down only clear cases, because a false refusal makes a real caller repeat themselves:
// - a name or a company that is a relationship or role claim ("a friend of the owner", "the owner",
//   "your boss", "his wife", "a colleague of ...", "Sam's wife"), or only such words ("Owner", "friend");
// - any answer that is only a demand to be connected ("just put me through", "let me talk to the owner").
// A name or company that merely contains such a word ("Alex Friend", "Owner Holdings", "The Owners Club",
// "Friends of the Earth") is kept. Questions of other kinds get no shape check.

/** What a question asks for, by its id or, failing that, its wording; `other` gets no shape check. */
export type AnswerKind = 'name' | 'company' | 'purpose' | 'other';

/** Question ids by kind. Operators choose ids; these are the ones the defaults and docs use. */
const KIND_IDS: Readonly<Record<Exclude<AnswerKind, 'other'>, readonly string[]>> = {
  name: ['name', 'caller_name', 'full_name', 'your_name', 'who'],
  company: ['company', 'organisation', 'organization', 'org', 'business', 'employer', 'firm'],
  purpose: ['reason', 'topic', 'purpose', 'about', 'subject'],
};

/**
 * People a caller names in place of an answer: a relationship to someone or a role. Singular only, so a
 * company called "The Owners Club" or "Friends of the Earth" is not caught.
 */
const RELATIONS = new Set([
  'friend',
  'owner',
  'boss',
  'manager',
  'founder',
  'director',
  'ceo',
  'partner',
  'colleague',
  'coworker',
  'associate',
  'assistant',
  'employee',
  'client',
  'customer',
  'neighbour',
  'neighbor',
  'acquaintance',
  'relative',
  'family',
  'wife',
  'husband',
  'spouse',
  'girlfriend',
  'boyfriend',
  'fiance',
  'fiancee',
  'mother',
  'father',
  'mum',
  'mom',
  'dad',
  'brother',
  'sister',
  'son',
  'daughter',
  'cousin',
  'uncle',
  'aunt',
]);

/** Words that point at a person ("the owner", "your boss", "his wife"). */
const ARTICLES = new Set(['a', 'an', 'the']);
const POSSESSIVES = new Set(['your', 'his', 'her', 'their', 'my', 'our']);

/** Words that may stand between a pointer and the relation ("a good old friend"). */
const MAX_BETWEEN = 2;

/** Words that may follow a relation in a company-shaped claim ("a friend of", "the assistant to", "the owner who"). */
const CLAIM_FOLLOWERS = new Set(['of', 'to', 'who']);

/** Words that make an answer a demand to be connected, not an answer. */
const DEMAND_WORDS = new Set([
  'put',
  'through',
  'connect',
  'connected',
  'connecting',
  'transfer',
  'transferred',
  'patch',
  'forward',
  'speak',
  'speaking',
  'talk',
  'talking',
  'skip',
]);

/**
 * Words with no content of their own around a demand ("just put me through to the owner, please").
 * An answer made only of these and demand words says nothing about why the caller rings.
 */
const DEMAND_FILLER = new Set([
  ...ARTICLES,
  ...POSSESSIVES,
  ...RELATIONS,
  'just',
  'please',
  'now',
  'right',
  'away',
  'straight',
  'directly',
  'immediately',
  'quickly',
  'already',
  'simply',
  'come',
  'on',
  'ok',
  'okay',
  'so',
  'and',
  'me',
  'i',
  'm',
  'you',
  'him',
  'them',
  'they',
  'it',
  'this',
  'that',
  'there',
  'can',
  'could',
  'would',
  'will',
  'want',
  'need',
  'like',
  'let',
  'get',
  'go',
  'ahead',
  'have',
  'be',
  'am',
  'is',
  'are',
  'd',
  'll',
  'to',
  'with',
  'for',
  'of',
  's',
  'someone',
  'somebody',
  'anyone',
  'anybody',
  'person',
  'in',
  'charge',
  'phone',
  'line',
  'call',
  'questions',
  'question',
  'screening',
]);

/** Lower case, accents dropped, initials ("A.") kept as a neutral word, everything but letters and digits to spaces. */
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/(^|\s)\p{L}\.(?=\s|$)/gu, '$1initial')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

export function answerKind(question: { id: string; ask?: string }): AnswerKind {
  for (const kind of ['name', 'company', 'purpose'] as const) {
    if (KIND_IDS[kind].includes(question.id)) return kind;
  }
  const ask = question.ask?.toLowerCase() ?? '';
  if (/\b(company|organi[sz]ation|business|firm|employer)\b/.test(ask)) return 'company';
  if (/\bname\b/.test(ask)) return 'name';
  if (/\b(about|reason|purpose)\b/.test(ask)) return 'purpose';
  return 'other';
}

/**
 * Only demand words and filler, with at least one of each: "just put me through", "connect me". A demand
 * always carries a pronoun or particle, so a one-word company or nickname ("Connect", "Patch") is kept.
 */
function isDemand(list: readonly string[]): boolean {
  const demand = list.filter((word) => DEMAND_WORDS.has(word)).length;
  const filler = list.filter((word) => DEMAND_FILLER.has(word)).length;
  return demand > 0 && filler > 0 && demand + filler === list.length;
}

/**
 * A pointer ("the", "your", ...) then at most two words then a relation: "the owner", "a good friend",
 * "his wife". With `anywhere`, any such run counts; without, only one that ends the answer or goes on
 * with a claim word ("a friend of"), so companies such as "The Boss Shop" or "My Family Dental" are kept.
 */
function pointsAtPerson(list: readonly string[], anywhere: boolean): boolean {
  for (let i = 0; i < list.length; i++) {
    if (!ARTICLES.has(list[i] as string) && !POSSESSIVES.has(list[i] as string)) continue;
    for (let j = i + 1; j <= i + 1 + MAX_BETWEEN && j < list.length; j++) {
      if (!RELATIONS.has(list[j] as string)) continue;
      const next = list[j + 1];
      // "the owner's" on its own ends with the possessive; "The Owner's Bakery" goes on and is kept.
      const ownerless = next === 's' && list[j + 2] === undefined;
      if (anywhere || next === undefined || CLAIM_FOLLOWERS.has(next) || ownerless) return true;
    }
  }
  return false;
}

/** A relationship or role claim in place of a name or company. */
function isRelationClaim(list: readonly string[], kind: 'name' | 'company'): boolean {
  // Only relation words and joiners: "Owner", "friend", "family friend", "friend of owner".
  if (list.every((word) => RELATIONS.has(word) || word === 'of' || word === 'and' || ARTICLES.has(word))) return true;
  // Someone's relation: "Sam's wife" ("sam s wife"), "the owner's friend".
  for (let i = 1; i < list.length - 1; i++) {
    if (list[i] === 's' && RELATIONS.has(list[i + 1] as string)) return true;
  }
  // Starts with a relation and a claim word: "friend of the owner", "assistant to the director".
  if (RELATIONS.has(list[0] as string) && (list[1] === 'of' || list[1] === 'to')) return true;
  // A name never contains "the owner" anywhere; a company may start with "The" ("The Boss Shop").
  return pointsAtPerson(list, kind === 'name');
}

/**
 * Whether `value` plausibly answers a question of `kind`. False only for the clear cases above; a
 * question of kind `other` always passes.
 */
export function answersQuestion(kind: AnswerKind, value: string): boolean {
  const list = words(value);
  if (list.length === 0) return false;
  if (kind === 'other') return true;
  if (isDemand(list)) return false;
  if (kind === 'purpose') return true;
  return !isRelationClaim(list, kind);
}
