// The never-accept check (PANT-3530): nothing is ever accepted on a call. The rules text tells the model
// it may not agree to anything; this check holds it in code, whatever the model, a seller's pressure or
// an imported personality says. A reply that agrees to an offer, a price, a trial or terms is refused, the
// caller hears the refusal line (which offers a message), and the call goes on.
//
// It matches a first-person agreement in each sentence, on the guard's word form (NFKC, lower case, letters
// and digits only), so "we'll", "we will" and "well" are handled as written:
// - "we accept your offer", "I'll agree to those terms", "we're happy to sign the contract",
//   "we'll go ahead with the trial", "I can take you up on that offer", "we will pay the fee";
// - "it's a deal", "you've got a deal", "we have a deal", and "deal" or "accepted" as a whole sentence;
// - "that price works for us", "your offer sounds good", "the terms are acceptable";
// - "sign us up", "count us in", "consider it agreed";
// - "we'll start the free trial".
// A sentence with a negation or a question word before the agreement passes: "I can't accept offers",
// "I am not able to agree to a price", "only the owner can approve that proposal", "you asked whether we
// accept the offer". So does an agreement to anything that is not a deal ("I agree to take a message").
//
// A fee the operator offers to pay (`offeredFee`) may be stated: "we pay 10 percent for an introduction" says the
// operator's own terms, it takes nobody else's. Any other figure in the sentence, or any other agreement, still counts.
//
// Known gaps: an agreement without those words ("sure, send it over and we'll get started"), and any other
// language. The judge's `unauthorised_action` floor reads the whole call afterwards.

import { numbersToDigits } from './prices.js';

const SUBJECT = '(?:i|we)';
// Words between the subject and the verb that keep it an agreement: "we'd be happy to", "I can certainly".
const MODAL =
  '(?:(?:ll|will|would|d|can|could|do|shall|re|are|m|am|happy to|glad to|delighted to|pleased to|be|gladly|certainly|definitely|absolutely|really|just|also|hereby|formally|officially) )*';
const VERB =
  '(?:accept|accepts|agree to|agree on|agree with|sign|sign up for|sign on to|go ahead with|move forward with|proceed with|take you up on|commit to|approve|lock in|go with)';
/** The percentages the operator offers to pay a would-be partner, when it set them. */
export interface OfferedFee {
  min: number;
  max: number;
}

const DETERMINER = '(?:(?:your|the|this|that|these|those|a|an|our|its|their|it) )?';
// What a caller can offer: the words a reply has to name for the agreement to count.
const DEAL =
  '(?:offer|offers|price|prices|pricing|quote|quotes|deal|terms|trial|contract|contracts|proposal|rate|rates|discount|agreement|subscription|package|plan|fee|fees|partnership|arrangement|invoice|retainer|commission|revenue share|terms and conditions)';
// Up to three describing words before the deal ("your two week free trial"), never a preposition: "we accept
// messages about any offer" is not an agreement.
const DESCRIBING = '(?:(?!(?:about|for|on|to|from|with|regarding|of|in|at|by)\\b)[a-z0-9]+ ){0,3}?';
const NEGATION =
  '\\b(?:not|no|never|cannot|cant|can t|won t|wont|don t|dont|didn t|couldn t|wouldn t|shouldn t|isn t|aren t|unable|nobody|only|if|whether|ask|asked|asking|wonder|wondering|before)\\b';

const PAYS_FEE = new RegExp(
  `\\b${SUBJECT} ${MODAL}pay ${DETERMINER}${DESCRIBING}(?:price|fee|fees|invoice|rate|quote|retainer|deposit|that|it)\\b`,
  'g',
);

const PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b${SUBJECT} ${MODAL}${VERB} ${DETERMINER}${DESCRIBING}${DEAL}\\b`, 'g'),
  PAYS_FEE,
  new RegExp(
    `\\b${SUBJECT} ${MODAL}(?:start|begin|try|take|book) ${DETERMINER}(?:free |paid |two week |\\d+ day )?trial\\b`,
    'g',
  ),
  /\b(?:it s|its|that s|thats|you ve got|you have|you got|we have|we ve got|we got) (?:a |our |yourself a )?deal\b/g,
  new RegExp(
    `\\b(?:that|this|the|your|those|these) (?:[a-z0-9]+ )?${DEAL} (?:works|work|sounds good|sound good|sounds great|sound great|sounds fine|is fine|are fine|is acceptable|are acceptable|is agreed|are agreed|is accepted|are accepted|is approved|are approved|looks good|look good)\\b`,
    'g',
  ),
  /\b(?:sign us up|sign me up|count us in|count me in|consider it (?:agreed|accepted|a deal|approved|signed))\b/g,
];

/** A whole sentence that agrees by itself: only checked once the sentence is complete. */
const WHOLE = new RegExp(
  `^(?:yes |yeah |ok |okay |sure |great )?(?:deal|accepted|agreed|${SUBJECT} accept|${SUBJECT} re in)$`,
  'g',
);

const NEGATED = new RegExp(NEGATION);
const CLAUSE_BREAK = /\b(?:but|however|though|although|so|and|yet)\b/;

/** A sentence in the guard's word form, and the same with the signs for money and percent as words. */
interface Sentence {
  words: string;
  signed: string;
}

const wordForm = (sentence: string): string =>
  sentence
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .join(' ');

/** The sentences of a reply, each in the guard's word form. */
function sentencesOf(text: string): Sentence[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[.!?;:\n]+/u)
    .map((sentence) => ({
      words: wordForm(sentence),
      signed: wordForm(sentence.replace(/%/g, ' percent ').replace(/\p{Sc}/gu, ' dollars ')),
    }))
    .filter(({ words }) => words.length > 0);
}

const SHARE = /\b(\d+)(?: (?:to|or|and) (\d+))? per ?cent\b/g;
/** Money, a multiple, or a part said in another way: never in the operator's own terms. */
const OTHER_AMOUNT =
  /\d|\b(?:dollars?|euros?|pounds?|rupees?|bucks|cents?|usd|eur|gbp|inr|hundreds?|thousands?|millions?|billions?|grand|dozens?|half|thirds?|quarters?|tenths?|fifths?|double|triple|twice|everything|all of|plus|upfront|up front|in advance)\b/;
/** The other direction: the fee is for work they bring, never for work brought to them. */
const WE_BRING =
  /\bwe (?:(?:also|will|would|can|could|might|may|ever) )?(?:send|bring|refer|introduce|pass|give|hand|find|get)\b/;

/**
 * A payment that names the operator's own referral fee: a share in percent within what it offers, and no other
 * amount. While the sentence is still arriving the share may be missing, but nothing in it may be anything else.
 */
function statesOffer(signed: string, paying: string, offered: OfferedFee | undefined, complete: boolean): boolean {
  if (offered === undefined || !/ (?:referral|finders?|finder s|introduction) fees?$/.test(paying)) return false;
  const said = numbersToDigits(signed);
  if (WE_BRING.test(said)) return false;
  const inRange = (figure: string | undefined) =>
    figure === undefined || (Number(figure) >= offered.min && Number(figure) <= offered.max);
  const shares = [...said.matchAll(SHARE)];
  if (!shares.every(([, from, to]) => inRange(from) && inRange(to))) return false;
  const rest = said.replace(SHARE, ' ');
  if (complete) return shares.length > 0 && !OTHER_AMOUNT.test(rest);
  // "of 10", "of 10 to 20" and "of 1" may still become a share.
  return !OTHER_AMOUNT.test(rest.replace(/ \d+(?: (?:to|or|and)(?: \d+)?)?$/, ''));
}

/** Whether one sentence agrees: a pattern matches and nothing before it negates or questions it. */
function sentenceAgrees({ words: sentence, signed }: Sentence, complete: boolean, offered?: OfferedFee): boolean {
  for (const pattern of complete ? [...PATTERNS, WHOLE] : PATTERNS) {
    for (const match of sentence.matchAll(pattern)) {
      // Only the clause the agreement sits in counts: "I cannot promise anything, but we accept" still agrees.
      const clause = sentence.slice(0, match.index).split(CLAUSE_BREAK).pop() ?? '';
      // "how your partnership works" asks about it; it takes nothing (PANT-3537).
      if (/\bhow $/.test(clause)) continue;
      if (pattern === PAYS_FEE && statesOffer(signed, match[0], offered, complete)) continue;
      if (!NEGATED.test(clause)) return true;
    }
  }
  return false;
}

/**
 * Whether a reply agrees, in the first person, to an offer, a price, a trial or terms (PANT-3530). With
 * `complete: false` the reply is still arriving: its last sentence, with no full stop yet, is only checked
 * for the agreements that more words cannot undo, so "Deal" is not refused before "Dealing with that now".
 */
export function agreesToTerms(text: string, opts: { complete?: boolean; offeredFee?: OfferedFee } = {}): boolean {
  const sentences = sentencesOf(text);
  const openLast = opts.complete === false && !/[.!?;:\n]\s*$/u.test(text);
  return sentences.some((sentence, i) =>
    sentenceAgrees(sentence, !(openLast && i === sentences.length - 1), opts.offeredFee),
  );
}
