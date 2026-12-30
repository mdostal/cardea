// The caller's request to stop recording (s1-recording-minimum, D42), detected by code. The model
// has no recording action, so these phrases are the only way anything said on a call reaches the
// recording, and all they can do is stop it. Deterministic: English phrases with the usual
// speech-to-text spellings. An ordinary refusal counts as well as the phrase of the long
// announcement (PANT-4294), because the short one names none; where a sentence could be either, it
// stops. It never detects a request to start recording, to keep it on or to change a setting. A
// refusal in words it does not know leaves the recording running, and the model then says which
// words stop it (screening/rules-text.ts).

/** Only this much of a turn is read. */
export const STOP_DETECTOR_MAX_CHARS = 2000;

const THING =
  '(?:(?:the|this|that|your|any|all|being|on|with)\\s+)*(?:(?:call|audio|voice|tape)\\s+)?(?:record(?:ing|er|ings|ed)?|tap(?:e|ing))';
const DONT = '(?:do\\s+not|dont|don\\s+t|do\\s+n\\s+t)';
const NOT = `(?:${DONT}|never|not|no\\s+need\\s+to|cannot|cant|can\\s+t|wont|won\\s+t)`;
const ENDS = '(?:stop|end|cease|quit|halt|pause|cancel|kill|cut)';
const DONE = '(?:recorded|taped)';
/** The small words that may stand between a refusal and what is refused. */
const SMALL =
  '(?:(?:to|be|being|been|get|getting|have|having|with|of|that|it|its|is|was|are|were|if|when|for|on|in|about|you|me|us|my|our|your|we|i|the|a|any|this|call|line|conversation|chat|voice|audio|phone|anyone|anybody|somebody|someone|everything|is|really|actually|please|just)\\s+)*';
/**
 * "recording" as what is done to this call, not a studio, a song or a file: it ends the thought, or goes on
 * with who or what is recorded.
 */
const DOING =
  '(?:recording|taping|recordings)(?=$|\\s+(?:me|us|this|my|our|the\\s+(?:call|line|conversation)|please|at\\s+all|here|now|today|thanks|thank|so|and|but|because|if|of\\s+(?:me|us|this|my|our|the\\s+call))\\b)';
/** Refused or wished away: "recorded", "you to record this", "a recording". */
const REFUSED = `(?:${DONE}\\b|${DOING}|(?:you|anyone|anybody|somebody|someone|them)\\s+(?:to\\s+)?(?:be\\s+)?(?:record|tape|recording|taping)\\b)`;
const SOMEBODY_NOT =
  '(?:do\\s+not|dont|don\\s+t|do\\s+n\\s+t|does\\s+not|doesnt|doesn\\s+t|did\\s+not|didnt|didn\\s+t|would\\s+not|wouldnt|wouldn\\s+t|am\\s+not|im\\s+not|i\\s+m\\s+not|are\\s+not|were\\s+not|is\\s+not|isnt|isn\\s+t|not|never)';
const HOW = '(?:(?:really|actually|particularly|at\\s+all|exactly|feel|very|so|too|all\\s+that|that)\\s+)*';

const PHRASES: readonly RegExp[] = [
  // "stop recording", "end the recording", "stop being recorded", "pause the recording".
  `\\b${ENDS}\\s+${THING}\\b`,
  // "turn off the recording", "switch the recording off", "I want the recording off", "recording off please".
  `\\b(?:turn|switch|shut)\\s+(?:off\\s+${THING}\\b|${THING}\\s+off\\b)|\\bdisable\\s+${THING}\\b`,
  `\\b(?:want|like|need|have|get|put)\\s+(?:the|this|that|your)\\s+(?:recording|recorder|tape)\\s+(?:to\\s+be\\s+)?(?:off|stopped|ended|(?:turned|switched)\\s+off)\\b`,
  '^(?:the\\s+)?recording\\s+off\\b',
  // "don't record", "do not record this call", "please do not tape me"; not "I don't record my expenses".
  `(?<!\\b(?:i|we|they|people)\\s)\\b${DONT}\\s+(?:be\\s+)?(?:record|recording|tape|taping)\\b`,
  '\\b(?:never|please\\s+not|lets\\s+not|let\\s+s\\s+not|let\\s+us\\s+not)\\s+(?:record|tape)\\s+(?:me|us|this|my|our|the\\s+call)\\b',
  // "I don't want to be recorded", "I'm not comfortable with this being recorded", "she doesn't like being recorded".
  `\\b${SOMEBODY_NOT}\\s+${HOW}(?:want|wish|like|comfortable|okay|ok|happy|fine|cool|keen|good|at\\s+ease|prepared|willing|ready|here|calling)\\s+${SMALL}${REFUSED}`,
  // "I'd rather not be recorded", "I would prefer this wasn't recorded", "I'd rather you didn't record".
  `\\b(?:rather|prefer|prefer\\s+it|appreciate\\s+it)\\s+${SMALL}(?:not|dont|don\\s+t|didnt|didn\\s+t|wasnt|wasn\\s+t|werent|weren\\s+t|isnt|isn\\s+t)\\s+${SMALL}(?:record(?:ed|ing)?|tap(?:e|ed|ing))\\b`,
  `\\b(?:rather|prefer)\\s+no\\s+(?:recording|taping)\\b`,
  // "I don't consent to recording", "I never agreed to be recorded", "you do not have my permission to record".
  `\\b(?:${SOMEBODY_NOT}|cannot|cant|can\\s+t|wont|won\\s+t|will\\s+not|no)\\s+${HOW}(?:have\\s+|give\\s+|giving\\s+|given\\s+|got\\s+|gave\\s+)?(?:you\\s+)?(?:my\\s+|our\\s+|any\\s+)?(?:consent|agree|agreed|consented|consenting|agreeing|permission|authori[sz]e|allow|permit|accept|approve|okay)\\s+${SMALL}(?:record(?:ed|ing|ings)?|tap(?:e|ed|ing))\\b`,
  // "I refuse to be recorded", "I object to being recorded", "I want to opt out of the recording".
  `(?<!\\b(?:they|he|she|who|people|customers|clients|some|many)\\s)\\b(?:refuse|refusing|object|objecting|decline|declining|opt\\s+out|opting\\s+out|withdraw|revoke)\\s+${SMALL}(?:(?:consent|permission)\\s+)?${SMALL}(?:recorded|recording|taped|taping)\\b`,
  // "Can you not record this?", "could this not be recorded", "would you mind not recording".
  `\\b(?:can|could|would|will|may|please|just|should|must|better|you\\s+to|want\\s+to|like\\s+to)\\s+(?:(?:we|you|i|this|it|the\\s+call|this\\s+call|mind|please)\\s+)*not\\s+(?:be\\s+|being\\s+|to\\s+be\\s+)?(?:record|recorded|recording|tape|taped|taping)\\b`,
  // "You can't record me", "this may not be recorded".
  '\\byou\\s+(?:may\\s+not|cannot|can\\s+not|cant|can\\s+t|must\\s+not|mustnt|should\\s+not|shouldnt|shouldn\\s+t|are\\s+not\\s+allowed\\s+to|re\\s+not\\s+allowed\\s+to|youre\\s+not\\s+allowed\\s+to|dont\\s+(?:need|have)\\s+to|don\\s+t\\s+(?:need|have)\\s+to|do\\s+not\\s+(?:need|have)\\s+to)\\s+(?:record|tape)(?=$|\\s+(?:me|us|this|my|our|it|the\\s+call)\\b)',
  `\\b(?:i|we|this|this\\s+call|the\\s+call|my\\s+voice)\\s+(?:cannot|can\\s+not|cant|can\\s+t|must\\s+not|mustnt|should\\s+not|shouldnt|shouldn\\s+t|may\\s+not|will\\s+not|wont|won\\s+t)\\s+be\\s+${DONE}\\b`,
  '\\b(?:no\\s+need|illegal|against\\s+the\\s+law|not\\s+allowed|not\\s+legal)\\s+(?:for\\s+you\\s+)?to\\s+(?:record|tape)\\s+(?:me|us|this|my|our|the\\s+call)\\b',
  // "I hate being recorded", "I'm uncomfortable being recorded", "I do mind being recorded".
  `\\b(?:hate|uncomfortable|unhappy|uneasy|nervous|i\\s+mind|do\\s+mind)\\s+${SMALL}(?:${DONE}\\b|${DOING})`,
  // "Take me off the recorded line", "keep my name out of the recording".
  '\\b(?:take|get|leave|keep|remove|switch|move)\\s+(?:(?:me|us|this|it|my|our|your|voice|name|call|the)\\s+)+(?:off|out\\s+of|from)\\s+(?:(?:the|this|that|your|a|any)\\s+)*(?:recorded\\s+(?:line|call)|recording|tape)\\b',
  '\\b(?:to|on|use|want|need|prefer|have|get|over)\\s+(?:a|an)\\s+(?:line\\s+that\\s+is\\s+not\\s+recorded|(?:un|non\\s+)recorded\\s+(?:line|call))\\b',
  // "Can we do this without recording?"
  `\\bwithout\\s+${SMALL}(?:${DONE}\\b|${DOING})`,
].map((source) => new RegExp(source));

/** A sentence that is nothing but the refusal: "No recording, please.", "Not on a recorded line." */
const LEAD = '(?:(?:please|sorry|hi|hello|hey|ok|okay|and|but|so|well|um|uh|first|also|no|yes|yeah)\\s+)*';
const ALONE = new RegExp(
  `^${LEAD}(?:no\\s+(?:more\\s+)?(?:(?:call|audio|voice)\\s+)?(?:recordings?|taping)|not\\s+(?:on\\s+(?:a|the|this)\\s+recorded\\s+line|recorded|while\\s+(?:you\\s+are|youre|you\\s+re|this\\s+is|im|i\\s+m|i\\s+am)\\s+(?:being\\s+)?record(?:ing|ed)))(?:\\s+(?:please|of\\s+me|of\\s+this|of\\s+this\\s+call|on\\s+this\\s+call|of\\s+my\\s+voice|for\\s+me|today|at\\s+all|thanks|thank\\s+you))*$`,
);
/** "don't stop recording", "no need to turn off the recording": the opposite request. */
const KEEP = new RegExp(
  `\\b${NOT}\\s+(?:please\\s+)?(?:${ENDS}\\s+${THING}|(?:turn|switch|shut)\\s+(?:off\\s+${THING}|${THING}\\s+off))\\b`,
);

/** Lower case, apostrophes dropped, everything that is not a letter or a digit turned into one space. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * True when the text asks for recording to stop, or refuses it. A turn that asks for both ("don't stop
 * recording") is not a stop request.
 */
export function detectStopRequest(text: string): boolean {
  if (typeof text !== 'string') return false;
  const read = text.slice(0, STOP_DETECTOR_MAX_CHARS);
  const said = normalise(read);
  if (!/record|tap/.test(said) || KEEP.test(said)) return false;
  if (PHRASES.some((phrase) => phrase.test(said))) return true;
  return read.split(/[.!?;,\n]+/).some((part) => ALONE.test(normalise(part)));
}
