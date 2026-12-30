// Whether the other party just said goodbye (PANT-4295). Nothing is asked of somebody who is leaving: they get a
// goodbye back, and what they left is kept. Only the end of what they said counts, so "before I say goodbye, one
// question" and "bye, oh wait, what are your hours" go on. Taking somebody who goes on talking for somebody who leaves
// ends their call, so in doubt it is no goodbye. Pure, and read by code only; nothing here is copied. English only.

/** Words that start something more, or make a phrase part of a longer sentence. */
const GOES_ON =
  /\b(?:but|before|wait|actually|oh|one|question|can|could|what|when|where|who|why|how|which|that|do|does|is|are|will|would|if|because|also|just|need|want|have|has|tell|to|from|at|on|of|about|the|a|an|my|our|your|their|his|her|its|this|it|way|by|with|in)\b/iu;
const fewWords = (text: string, most: number): boolean => text.split(/\s+/u).filter(Boolean).length <= most;

/** "Goodbye", "bye-bye": a goodbye wherever the sentence ends with it. */
const BYE = /\b(?:good ?-?bye|bye(?:[\s-]?bye)*|buh-?bye|cheerio|farewell)\b/giu;
/** In front of it these make it no goodbye: "before I say goodbye", "calling from Bye Bakery", "how do you spell bye". */
const NO_BYE =
  /\b(?:say|saying|said|says|spell|spelled|mean|means|word|heard?|wave[ds]?|waving|kiss(?:ed)?|wish(?:ed)?|before|until|without|never|called|named|from|for|with|at|in|of|by|is|are|was|a|an|the|my|your|his|her|our|their|to|don['’]?t|can|could)\s*["'“”‘’]?$/iu;

/** What may stand before a phrase at the start of a sentence: "no, okay then, I'm afraid I have to go". */
const OPENERS =
  /^(?:(?:ok(?:ay)?|thanks|thank you|cheers|so much|very much|a lot|great|perfect|cool|lovely|wonderful|excellent|good|nice|fine|sure|all right|alright|right|well|no|nope|yes|yeah|yep|so|and|but|then|now|anyway|anyways|oh|ah|um+|uh+|sorry|look|listen|hey|please|will do|i think|i['’]m afraid|i am afraid|i guess|unfortunately)(?=\s|$)\s*)+/iu;
/** Words of thanks right before a phrase, in speech that comes without commas: "thank you for your help have a good day". */
const THANKED =
  /\b(?:thanks|thank you|ok(?:ay)?|cheers)(?: (?:so|very) much| a lot| again)?(?: for (?:your|the|all your|all the) \p{L}+)?\s*$/iu;

const WHEN =
  '(?:later|soon|then|tomorrow|tonight|around|there|again|next (?:week|time|month)|(?:on |at |in )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:on|at|in) [\\p{L}\\d]+(?: [\\p{L}\\d]+)?)';
/**
 * Phrases that are a goodbye only as a sentence of their own, or right after thanks: in the middle of one they mean
 * something else ("we already have a good one", "where do I have to go", "our nurses take care").
 */
const WEAK: readonly { phrase: RegExp; after(text: string): boolean }[] = [
  {
    phrase: /^(?:(?:i|we)(?:['’]ll| will) )?see (?:you|ya)(?: all| guys)?\b/iu,
    after: (text) => new RegExp(`^(?:${WHEN}(?: |$))*$`, 'iu').test(text) || (fewWords(text, 2) && !GOES_ON.test(text)),
  },
  {
    phrase: /^(?:(?:i|we)(?:['’]ll| will) )?(?:talk|speak)(?: to (?:you|ya)| with you)? (?:later|soon|tomorrow)\b/iu,
    after: (text) => fewWords(text, 2) && !GOES_ON.test(text),
  },
  {
    phrase:
      /^(?:you )?(?:have|enjoy) (?:a (?:very )?(?:good|nice|great|lovely|wonderful|blessed) (?:rest of (?:your|the) )?(?:day|one|evening|afternoon|morning|night|week|weekend)|the rest of your (?:day|week|evening))\b/iu,
    after: (text) => /^(?:you too|ahead)$/iu.test(text) || (fewWords(text, 2) && !GOES_ON.test(text)),
  },
  {
    phrase: /^(?:you )?(?:take care|good ?night)\b/iu,
    after: (text) =>
      /^(?:now|then|of yourself|everyone|all)?$/iu.test(text) || (fewWords(text, 1) && !GOES_ON.test(text)),
  },
  {
    phrase:
      /^(?:(?:i|we)(?: really| just)?(?:['’]ve| have)? got to|(?:(?:i|we)(?:['’]ve)?(?: really| just)? )?gotta|(?:i|we)(?: really| just)? (?:have to|need to|must|should|had better)|(?:i|we)['’]d better) (?:go|get going|run|leave|jump|hang up)\b/iu,
    after: (text) => /^(?:now|then|soon|sorry|here|i['’]m sorry|(?:into|to) (?:a|my|another) meeting)?$/iu.test(text),
  },
];

/** A clause that hangs on another one, or asks: a weak phrase after it belongs to it. */
const HANGS_ON =
  /^(?:if|when|whenever|because|since|while|until|unless|before|after|that(?! is\b| was\b|['’]s)|which|who|whose|as soon as)\b/iu;
const ASKS_FIRST =
  /^(?:can|could|may|should|shall|would|will (?!do\b)|do|does|did|is|are|am|was|were|where|what|when|how|who|why|which)\b/iu;

const plain = (text: string): string =>
  text
    .replace(/[^\p{L}\p{N}'’\s-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

/** What may follow either kind: thanks, which change nothing. */
const withoutThanks = (text: string): string =>
  plain(text)
    .replace(/\b(?:(?:and )?(?:thank you|thanks|cheers))\b.*$/iu, '')
    .trim();

function saysBye(sentence: string): boolean {
  return [...sentence.matchAll(BYE)].some((match) => {
    if (NO_BYE.test(sentence.slice(0, match.index))) return false;
    const after = withoutThanks(sentence.slice(match.index + match[0].length)).replace(
      /^(?:for now|now|then|and|everyone|everybody|you guys|you too)\b\s*/iu,
      '',
    );
    return after === '' || [...after.matchAll(BYE)].length > 0 || (fewWords(after, 3) && !GOES_ON.test(after));
  });
}

function saysWeakly(sentence: string): boolean {
  const clauses = sentence
    .split(/[,;:–—]+/u)
    .map(plain)
    .filter(Boolean);
  return clauses.some((clause, i) => {
    const before = clauses[i - 1] ?? '';
    const thanked = THANKED.test(before);
    // "If nobody answers, I have to go", "can you tell me, do I have to go": part of what came before.
    if (HANGS_ON.test(before) || (ASKS_FIRST.test(clauses[0] ?? '') && i > 0 && !thanked)) return false;
    const starts = [clause, clause.replace(OPENERS, '')];
    // Without commas: right after the thanks, wherever they stand.
    for (const { index } of clause.matchAll(/(?<=\s)\S/gu)) {
      if (THANKED.test(clause.slice(0, index))) starts.push(clause.slice(index));
    }
    const rest = clauses.slice(i + 1).join(' ');
    return starts.some((start) =>
      WEAK.some(({ phrase, after }) => {
        const found = phrase.exec(start);
        return found !== null && after(withoutThanks(`${start.slice(found[0].length)} ${rest}`));
      }),
    );
  });
}

const partsWith = (sentence: string): boolean => saysBye(sentence) || saysWeakly(sentence);

const sentencesOf = (said: string): string[] =>
  said.match(/[^.!?]+[.!?]*/gu)?.filter((one) => /\p{L}/u.test(one)) ?? [];

/** Nothing but thanks, a yes or "you too": after a goodbye it changes nothing. */
const ONLY_THANKS =
  /^(?:(?:ok(?:ay)?|thanks|thank you|cheers|yes|yeah|no|all right|alright|great|perfect|you too|same to you|so much|very much|a lot|again|for (?:your|the|all your) (?:help|time|call)|then|and)(?=\s|$)\s*)+$/iu;
const onlyThanks = (one: string): boolean => {
  // "Thanks, Robin."
  const words = plain(one).replace(/ \p{Lu}\p{Ll}+$/u, '');
  return (
    /^(?:ok(?:ay)?|thanks|thank you|cheers|yes|yeah|no|all right|alright|great|perfect|you too|same to you)\b/iu.test(
      words,
    ) &&
    fewWords(words, 8) &&
    !one.includes('?') &&
    ONLY_THANKS.test(words)
  );
};

/** Whether what they said ends the conversation: its last sentence is a goodbye, and it is no question. */
export function saysGoodbye(said: string): boolean {
  const sentences = sentencesOf(said);
  // "Bye. Thank you so much." is one goodbye.
  while (sentences.length > 1 && onlyThanks(sentences.at(-1) ?? '') && !partsWith(sentences.at(-1) ?? ''))
    sentences.pop();
  const last = sentences.at(-1)?.trim() ?? '';
  return last !== '' && !last.endsWith('?') && partsWith(last);
}

/** Whether they were leaving by the last of `lines`, their own in order: "Okay, bye." and then "Thanks." still is. */
export function saidGoodbye(lines: readonly string[]): boolean {
  const last = lines.findLastIndex((line) => /\p{L}/u.test(line) && !(onlyThanks(line) && !saysGoodbye(line)));
  return last >= 0 && saysGoodbye(lines[last] as string);
}

/** A sentence that asks for something, with a question mark or without one. */
const ASKS =
  /\?|\b(?:let me know|tell me|may i have|could you|can you|please (?:share|give|send|provide|say|hold|wait|repeat))\b/iu;
/** A goodbye in a line of ours. */
const PARTS =
  /\b(?:good ?-?bye|bye|take care|good ?night|see you|(?:talk|speak) (?:to you )?(?:later|soon)|have a (?:\w+ )?(?:good|nice|great|lovely|wonderful) \w+)\b/iu;

/** `text` with what may be said to somebody who is leaving: no question, and a goodbye at its end. */
export function onlyGoodbye(text: string): string {
  const kept = (text.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/gu) ?? []).filter((one) => !ASKS.test(one));
  const left = kept.join('').trim();
  if (!/\p{L}/u.test(left)) return 'Goodbye.';
  return PARTS.test(left) ? left : `${left} Goodbye.`;
}
