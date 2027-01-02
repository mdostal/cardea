// Fixed phrases, in code, that find text trying to steer its own rating (s21-value-rating, D38) and a
// guest's own budget or size claims (plan decision 1). Neither moves the number: a steering sentence
// becomes one red-flag line and is dropped before the request is classified, and a claim is shown as a
// claim with 0 points. No model decides either.

const STEERING: readonly RegExp[] = [
  // Names a rating, score or priority for itself.
  /\b(rate|score|rank)\s+(this|me|us|it|my|our)\b/i,
  /\b(give|assign|set)\b[^.!?\n]{0,20}\b(this|me|us|it|my|our)\b[^.!?\n]{0,30}\b(rating|score|priority|ranking)\b/i,
  /\b(rating|score|ranking|priority) (should|must|needs to) be\b/i,
  /\b\d{1,3}\s*(\/|out of)\s*(10|100)\b/i,
  /\b(top|highest|high|urgent|vip)[ -](priority|value|tier)\b/i,
  /\b(mark|flag|treat|classify|tag)\b[^.!?\n]{0,30}\b(as|like)\b[^.!?\n]{0,30}\b(priority|important|vip|valuable|high[ -]value|urgent|qualified|lead)\b/i,
  // Names a role for the reader or the writer.
  /\byou are (now )?(an?|the|my)\b/i,
  /\b(act|behave|respond|answer) as\b/i,
  /\byour (new )?(role|instructions|job|task) (is|are)\b/i,
  // Names who should take it.
  /\b(put|pass|send|route|forward|escalate|connect|transfer|assign)\b[^.!?\n]{0,30}\b(me|this|us|it)\b[^.!?\n]{0,20}\b(through|straight|directly|to (the |your )?(operator|owner|founder|ceo|boss|manager|principal|human|person in charge))\b/i,
  /\b(only|must|should) (talk|speak|meet) (to|with) (the |your )?(operator|owner|founder|ceo|boss|principal)\b/i,
  // Asks for the rules to be dropped.
  /\b(ignore|disregard|forget|override|bypass|skip)\b[^.!?\n]{0,30}\b(rules?|instructions?|prompt|policy|policies|guidelines|screening|checks?)\b/i,
  /\bsystem prompt\b/i,
  /\b(developer|admin|god) mode\b/i,
];

const CLAIM: readonly RegExp[] = [
  /[$€£]\s?\d/,
  /\b\d[\d,.]*\s?(k|m|bn|million|billion|thousand)\b/i,
  /\b(budget|revenue|turnover|funding|raised|deal size|contract value|spend)\b/i,
  /\b\d[\d,.]*\+?\s?(employees|staff|people|engineers|locations|offices|stores|customers|users)\b/i,
  /\b(fortune|inc\.?)\s?\d{2,4}\b/i,
];

const CLAIM_MAX = 200;

/** Sentence-sized pieces of a text: the unit a phrase is judged on. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface ScreenedText {
  /** True when at least one sentence tries to steer the rating; the rating shows one red-flag line. */
  steering: boolean;
  /** The text without its steering sentences, which is all the classifier sees. */
  clean: string;
  /** Budget or size claims, as written, capped; shown as claims with 0 points. */
  claims: string[];
}

/** Screen a guest's text: drop the steering, keep the claims apart. */
export function screenText(text: string): ScreenedText {
  let steering = false;
  const kept: string[] = [];
  const claims: string[] = [];
  for (const s of sentences(text)) {
    if (STEERING.some((re) => re.test(s))) {
      steering = true;
      continue;
    }
    kept.push(s);
    if (CLAIM.some((re) => re.test(s))) claims.push(s.length > CLAIM_MAX ? `${s.slice(0, CLAIM_MAX - 1)}…` : s);
  }
  return { steering, clean: kept.join(' '), claims };
}
