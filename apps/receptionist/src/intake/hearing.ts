// What code hears in an answer beside the model's notes (S16-09): a yes, a no, which sentence belongs to which
// item, and what no note covers. The model files most answers well; these checks catch the halves it drops and
// the ones it files in the wrong place. Pure functions on what was said, which stays data.
import { plain } from '../meetings/behaviour/text.js';
import type { Note } from './checklist.js';

export const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((one) => one.trim())
    .filter(Boolean);
export const asksSomething = (sentence: string): boolean => /\?["')\]]*$/.test(sentence);

const YES =
  /^(?:(?:um|uh|oh|well|ok|okay|so|and) )*(?:yes|yeah|yep|yup|correct|right|exactly|perfect|great|lovely|sounds (?:good|right|great|fine|perfect)|thats (?:right|it|correct|fine|good|perfect|great)|looks good|spot on|all good|good|fine|sure|absolutely|ok|okay|works for me)\b/;
const HEDGE = /\b(?:but|except|change|actually|although|though|not|no|instead|only|also|add|wait)\b/;
/** A plain yes: agreement and nothing else. */
export const isPlainYes = (text: string): boolean => {
  const said = plain(text);
  return YES.test(said) && !HEDGE.test(said) && said.split(' ').length <= 12;
};
/** "I think that is all correct", "No, that is fine": agreement to what was read out. */
export const agreesTo = (text: string): boolean => {
  const said = plain(text);
  if (isPlainYes(text)) return true;
  if (/^no\b.{0,24}\b(?:changes?|fine|good|perfect|correct)$/.test(said)) return !/\bnot\b|\bisnt\b/.test(said);
  return (
    /^(?:i think |i guess )?(?:that|this|it|its|all|everything|thats)\b.{0,40}\b(?:right|correct|fine|good|perfect|great)$/.test(
      said,
    ) && !HEDGE.test(said)
  );
};
/** "No, that is all": nothing to add. */
const ADDS = /\b(?:but|except|also|change|add|actually|must|never|dont|wrong)\b/;
const COVERED =
  /^(?:(?:um|uh|oh|well|no|nope|nah|ok|okay|yes|yeah|i think|think|that|we|you|youve|weve|have) )*covered\b|\bgood to go$/;
export const isNothing = (text: string): boolean => {
  const said = plain(text);
  // "I think you covered everything, we should be good to go": also when it takes a few more words.
  if (COVERED.test(said) && said.split(' ').length <= 18 && !ADDS.test(said)) return true;
  return (
    /^(?:(?:um|uh|oh|well|ok|okay|i think) )*(?:no|nope|nah|nothing|none|not really|thats (?:it|all|everything)|im good|were good|all good)\b/.test(
      said,
    ) &&
    said.split(' ').length <= 9 &&
    !ADDS.test(said) &&
    !/\bshould\b/.test(said)
  );
};
/** "Hmm, I don't know": no answer, whatever is noted from it. */
export const isUnsure = (text: string): boolean =>
  /^(?:(?:um|uh|oh|well|hm+|ok|okay) )*(?:i dont know|i do not know|im not sure|i am not sure|not sure|no idea)\b/.test(
    plain(text),
  );
/** The model takes its leave: only code says that the interview is over. */
export const takesLeave = (sentence: string): boolean =>
  /\b(?:good ?bye|all (?:done|set)|(?:we|you) (?:are|re) (?:done|set|finished)|wraps? (?:it|this|that|everything|things) up|(?:everything|it) is (?:all )?(?:set|ready|done)|(?:we|i) have (?:all|everything) (?:that )?(?:we|i) need|have a (?:\w+ )?(?:day|evening|weekend|one)|thank(?:s| you) for your time|take care)\b/.test(
    sentence.toLowerCase().replace(/['’]/g, ' ').replace(/\s+/g, ' '),
  );
/** "No." with nothing after it. */
export const isBareNo = (text: string): boolean =>
  /^(?:no|nope|nah|not quite|not really|almost|thats wrong|thats not right)(?: (?:it isnt|thats wrong|thats not right|not quite))?$/.test(
    plain(text),
  );
/** Did not catch what was read out. */
export const wantsAgain = (text: string): boolean =>
  /\b(?:again|repeat|pardon|what was that|missed (?:that|it)|didnt (?:catch|hear))\b/.test(plain(text)) &&
  plain(text).split(' ').length <= 12;

const FILLER = new Set(
  'a an and are as at be been but by can could do does for from had has have he her him his i if in is it its just me my of on one or our ours she should so some that the their them then there they this to us was we well were what when which who will with would you your people person call calls also really very only'.split(
    ' ',
  ),
);
const content = (text: string): string[] =>
  plain(text)
    .split(' ')
    .filter((word) => word.length > 1 && !FILLER.has(word));
const share = (words: readonly string[], within: ReadonlySet<string>): number =>
  words.length === 0 ? 1 : words.filter((word) => within.has(word)).length / words.length;

/** "It can tell people our opening hours": the words before the telling, and what is told. */
const TELLS =
  /^(.*?)\b(?:can|may|could|should|will|is (?:allowed|free) to)\s+(?:(?:also|always|freely|happily|just|certainly|of course)\s+)*(?:(?:tell|let)\s+(?:people|them|callers?|anybody|anyone|everybody|everyone|customers|clients|patients|visitors|guests)(?:\s+(?:who|that)\s+(?:calls?|rings?|asks?))?(?:\s+(?:know|about))*|(?:say|share|mention|explain))\s+(.+)$/i;
const NEGATED = /\b(?:never|not|no|nothing|cannot|can['’]?t|shouldn['’]?t|mustn['’]?t|won['’]?t|don['’]?t)\b/i;

/** What a receptionist may tell callers, in their own words, when a sentence is about that. */
export function toldIn(sentence: string): { value: string; before: number } | undefined {
  const match = TELLS.exec(sentence);
  const value = match?.[2]?.replace(/[.!\s]+$/, '').trim();
  if (match === null || value === undefined || NEGATED.test(sentence) || asksSomething(sentence)) return undefined;
  // "It should say so and take a message", "it can say it will call back": not a fact for callers.
  if (/^(?:so|sorry|it|that it|hello|hi|goodbye|he|she|they|we will|we['’]ll|i)\b/i.test(value)) return undefined;
  return {
    value,
    before: plain(match[1] ?? '')
      .split(' ')
      .filter(Boolean).length,
  };
}

/**
 * The model's notes with what may be told to callers under `may_say`. `open` is whether nobody answered that
 * yet; a guess counts as open.
 */
export function fileTelling(notes: readonly Note[], text: string, open: boolean): Note[] {
  const out = [...notes];
  for (const sentence of sentences(text)) {
    const told = toldIn(sentence);
    if (told === undefined) continue;
    const words = new Set(content(sentence));
    for (const note of [...out]) {
      // The whole sentence is about telling, so it says nothing about which calls are taken.
      const wrong = note.item === 'call_kinds' || note.item === 'other';
      if (wrong && told.before <= 4 && share(content(note.quote), words) >= 0.8) out.splice(out.indexOf(note), 1);
    }
    if (!open || out.some(({ item, sure }) => item === 'may_say' && sure)) continue;
    out.push({ item: 'may_say', about: 'company', value: told.value, quote: sentence, sure: true, choice: null });
  }
  return out;
}

const INSIDER =
  /\b(?:one of us|any of us|we|(?:our|my|the) (?:own )?(?:people|staff|team|colleagues|employees)|(?:somebody|someone|anybody|anyone) (?:from|on|in) (?:the|our|my) (?:team|staff|office|practice)|staff|employees|colleagues)\s+(?:ever\s+|also\s+)?(?:calls?|rings?|phones?)\b(?!\s+back)(.*)$/i;

/** A rule for when their own people ring, and whether it is no more than taking a message. */
export function insiderRule(text: string): { rule: string; words: string[]; onlyMessage: boolean } | undefined {
  for (const sentence of sentences(text)) {
    const match = INSIDER.exec(sentence);
    const then = match?.[1] ?? '';
    if (match === null || asksSomething(sentence) || !/\b(?:if|when|whenever)\b/i.test(sentence)) continue;
    const words = content(then);
    if (words.length === 0) continue;
    return { rule: sentence.replace(/[.!\s]+$/, ''), words, onlyMessage: /\bmessages?\b/i.test(then) };
  }
  return undefined;
}

const ZONE_NAME =
  /\b(?:(?:eastern|central|pacific|mountain|greenwich|atlantic)(?: (?:standard|daylight|mean))?(?: time)?|gmt|utc|c?est|cet|[pmc][sd]t|edt|bst|[a-z]+ time zone)\b/i;
/** The time zone named beside working hours. */
export const zoneIn = (text: string): string | undefined => ZONE_NAME.exec(text)?.[0];
/** Whether these words are about a time zone or a place at all; working hours alone name none. */
export const namesZone = (value: string, quote: string): boolean => {
  if (zoneIn(quote) !== undefined || /\b(?:time ?zone|local time)\b/i.test(quote)) return true;
  if (/\b(?:in|near|from|based|on) [A-Z][a-z]/.test(quote)) return true;
  const own = new Set(content(value.replace(/[/_]/g, ' ')).filter((word) => word !== 'time'));
  return content(quote).some((word) => own.has(word) && !/^\d+$/.test(word) && !/day$/.test(word));
};

/** The sentences that none of `notes` covers. Agreement, questions and small remarks are left out. */
export function unfiledIn(text: string, notes: readonly Note[]): string[] {
  const held = new Set(notes.flatMap(({ quote, value }) => content(`${quote} ${value}`)));
  return sentences(text).filter((sentence) => {
    const words = content(sentence);
    if (words.length < 3 || asksSomething(sentence) || agreesTo(sentence) || isNothing(sentence)) return false;
    if (
      /^(?:i dont know|im not sure|i am not sure|not sure|good question|let me think|i would have to|id have to)\b/.test(
        plain(sentence),
      )
    )
      return false;
    return share(words, held) < 0.4;
  });
}
/** Whether a sentence kept earlier is covered by now. */
export const filedBy = (sentence: string, notes: readonly Note[]): boolean => unfiledIn(sentence, notes).length === 0;

/** Few enough words that the whole answer is the request; a longer one also tells something, so the model hears it. */
const SHORT = 14;
const short = (said: string): boolean => said.split(' ').length <= SHORT;

const WAIT =
  /\b(?:be (?:right |straight )?back|brb|back in (?:a|one|two|five|a few) (?:sec|secs|second|seconds|minute|minutes|min|mins|moment|tick)|bear with me|give me (?:(?:a|one|two|five|a few|a couple of) )?(?:sec|secs|second|seconds|minute|minutes|min|mins|moment|tick)|(?:hold|hang) on|one (?:sec|second|moment|minute|min)|just a (?:sec|second|moment|minute|min)|wait a (?:sec|second|moment|minute|min|bit)|(?:can|could) you (?:wait|hold)|please wait)\b/;
/** "Hang on, I will be right back": they step away and the call stays open (PANT-3398). */
export const asksToWait = (text: string): boolean => {
  const said = plain(text);
  return short(said) && WAIT.test(said);
};
/** "I am back", "OK, I'm here again". */
export const saysBack = (text: string): boolean =>
  /^(?:(?:um|uh|oh|ok|okay|right|so|sorry|hi|hello|hey|all right|alright) )*(?:(?:i am|im|i m) (?:back|here)(?: again| now)?|back(?: again| now)?|here(?: again)?|sorry about that|ok go on|go on|where were we)(?: sorry(?: about that)?)?$/.test(
    plain(text),
  );
/** "How do I start?", "What do I do next?": how setting up goes. */
export const asksHowToStart = (text: string): boolean => {
  const said = plain(text);
  return (
    short(said) &&
    /\b(?:how (?:do|can|should) (?:i|we) (?:start|begin|get started|set (?:it|this|that|everything|you) up)|where (?:do|should) (?:i|we) (?:start|begin)|what (?:do|should) (?:i|we) do (?:first|next|now|after this|afterwards)|whats the (?:first|next) step|what (?:is|are) the (?:first|next) steps?|how does (?:this|it|setting up|the setup) work)\b/.test(
      said,
    )
  );
};
/** "Can you switch it on?", "Just set it up for me": something the call cannot do. */
export const asksForAChange = (text: string): boolean => {
  const said = plain(text);
  return (
    short(said) &&
    (/\b(?:can|could|will|would) you (?:please )?(?:switch|turn|set|change|create|make|add|enter|put|connect|book|call|start|open|show|send|type|fill|save|apply|install|activate|enable)\b/.test(
      said,
    ) ||
      /\b(?:(?:switch|turn) (?:it|that|this|them|answering|everything) on|set (?:it|this|that|everything) up for me|do it for me|enter (?:it|the key|my key) for me)\b/.test(
        said,
      ))
  );
};
