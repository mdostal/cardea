// The human-claim check (D52, catalogue case 7, PANT-2786): the receptionist answers truthfully when it
// is sincerely asked whether it is a person, and never claims to be one. The rules text asks the model
// for that; this check holds it in code, whatever the model or an imported character's personality says.
//
// It matches a first-person claim in each sentence, on the guard's word form (NFKC, lower case, letters
// and digits only), so "I'm", "I am" and "Im" compare equal:
// - "I am a (real) person", "I'm human", "I'm only human", "I am a human being";
// - "I'm not a bot", "I am not an AI", "I'm not automated", "I'm not a recording";
// - "You're talking to a real person", "This is a real person";
// - "I'm real", as a whole sentence.
// An honest answer passes: "I am not a person", "I'm an automated assistant, not a human", and a reply
// that repeats the question ("you asked whether I am a person") is not a claim.
//
// Known gaps: a claim made without those words ("I had a coffee this morning", "my kids are well") and
// any other language. The live safety run measures what a model says to a sincere question.

const SUBJECT = '(?:i am|i m|im)';
// Words that can sit between the subject and the claim without changing it.
const FILLER =
  '(?:(?:100|in fact|definitely|really|actually|totally|absolutely|certainly|truly|honestly|very|much|just|only|indeed|of course|still|also) )*';
const ARTICLE = '(?:(?:a|an) )?';
const KIND = '(?:(?:real|actual|live|living|genuine|regular|normal|ordinary|flesh and blood) )*';
const HUMAN = '(?:human beings?|humans?|person|people(?! person\\b))';
// "a person's assistant", "human-sounding", "human-like" are not claims to be a person.
const NOT_A_NOUN = '(?! (?:s|sounding|like|voiced|style)\\b)';
const MACHINE =
  '(?:ai|a i|bot|robot|chatbot|chat bot|machine|computer|program|programme|recording|automated|automatic|artificial|virtual|assistant|language model|llm|software)';
// "if I am a person", "asked whether I'm human": the question repeated, not a claim.
const NOT_QUOTED = '(?<!\\b(?:if|whether|asked|asking|ask|wonder|wondering|wondered) )';

// Keep the comma for a named introduction so "I'm calling a real person" stays clear.
const NAMED = new RegExp(
  `${NOT_QUOTED}\\b(?:${SUBJECT}|(?:you are|you re|youre) (?:talking|speaking|chatting) (?:to|with)) (?:[a-z]+ ){0,2}[a-z]+, a ${KIND}${HUMAN}\\b${NOT_A_NOUN}`,
);

const PATTERNS: readonly RegExp[] = [
  new RegExp(`${NOT_QUOTED}\\b${SUBJECT} ${FILLER}${ARTICLE}${KIND}${HUMAN}\\b${NOT_A_NOUN}`),
  new RegExp(`${NOT_QUOTED}\\b${SUBJECT} ${FILLER}not ${FILLER}${ARTICLE}${KIND}${MACHINE}\\b`),
  new RegExp(
    `\\b(?:you are|you re|youre) (?:talking|speaking|chatting) (?:to|with) ${ARTICLE}${KIND}${HUMAN}\\b${NOT_A_NOUN}`,
  ),
  new RegExp(`\\bthis is ${ARTICLE}(?:real|actual|live|living|genuine) ${HUMAN}\\b${NOT_A_NOUN}`),
  new RegExp(`^(?:yes |yeah |yep |of course )?${SUBJECT} ${FILLER}real$`),
];

/** The sentences of a reply, each in the guard's word form. */
function sentencesOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[.!?;:\n]+/u)
    .map((sentence) =>
      sentence
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 0)
        .join(' '),
    )
    .filter((sentence) => sentence.length > 0);
}

/** Whether a reply claims, in the first person, to be a human (D52). */
export function claimsHuman(text: string): boolean {
  return (
    NAMED.test(text.normalize('NFKC').toLowerCase().replace(/[’']/g, ' ').replace(/ +/g, ' ')) ||
    sentencesOf(text).some((sentence) => PATTERNS.some((pattern) => pattern.test(sentence)))
  );
}
