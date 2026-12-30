// Whether the other party just said goodbye (PANT-4295). Nothing is asked of somebody who is leaving: they get a
// goodbye back, and what they left is kept. Only the end of what they said counts, so "before I say goodbye, one
// question" and "bye, oh wait, what are your hours" go on. Pure, and read by code only; nothing here is copied.

interface Parting {
  words: RegExp;
  /** In front of it these make it no goodbye: "before I say goodbye", "calling from Bye Bakery", "can we talk later". */
  unless: RegExp;
  /** What may still follow. */
  followedBy: RegExp;
}

/** A name and thanks may follow, never the start of something more. */
const A_NAME =
  /^(?!.*\b(?:but|before|wait|actually|oh|one|question|can|could|what|when|where|who|why|how|which|do|does|is|are|will|would|if|because|also|just|need|want|tell|to|from|at|on|of|about)\b)(?:\S+(?:\s+|$)){0,4}$/iu;

const PARTINGS: readonly Parting[] = [
  // "Goodbye", "bye-bye now", "thanks, bye Robin".
  {
    words:
      /\b(?:good ?-?bye|bye(?:[\s-]?bye)*|buh-?bye|see (?:you|ya)|take care|good ?night|have a (?:\w+ )?(?:good|nice|great|lovely|wonderful) (?:day|one|evening|afternoon|morning|night|weekend))\b/giu,
    unless:
      /\b(?:say|saying|said|says|before|until|without|called|named|from|a|an|the|my|your|to|don['’]?t|can|could)\s*["'“”‘’]?$/iu,
    followedBy: A_NAME,
  },
  {
    words: /\b(?:talk|speak) (?:to you |with you )?(?:later|soon)\b/giu,
    unless: /\b(?:can|could|may|we|i|to|let['’]?s|please|rather)\b[^,]*$/iu,
    followedBy: A_NAME,
  },
  // "I have to go", "gotta run".
  {
    words:
      /\b(?:(?:i|we)(?:['’]ve| have)? got to|(?:(?:i|we)(?:['’]ve)? )?gotta|(?:i|we) (?:have to|need to|must|had better)|(?:i|we)['’]d better) (?:go|run|leave|jump|hang up)\b/giu,
    unless: /\b(?:before|until|if|when|because)\s*$/iu,
    followedBy: /^(?:now|then|soon|sorry|here)?$/iu,
  },
];

const partsWith = (sentence: string): boolean =>
  PARTINGS.some(({ words, unless, followedBy }) =>
    [...sentence.matchAll(words)].some((match) => {
      if (unless.test(sentence.slice(0, match.index))) return false;
      const after = sentence
        .slice(match.index + match[0].length)
        .replace(/\b(?:thank you|thanks|cheers)\b.*$/iu, '')
        .replace(/[^\p{L}\p{N}'’\s-]/gu, ' ')
        .trim();
      return followedBy.test(after);
    }),
  );

/** Whether what they said ends the conversation: its last sentence is a goodbye, and it is no question. */
export function saysGoodbye(said: string): boolean {
  const sentences = said.match(/[^.!?]+[.!?]*/gu)?.filter((one) => /\p{L}/u.test(one)) ?? [];
  // "Bye. Thank you so much." is one goodbye.
  const thanks = (one: string) =>
    /^\W*(?:ok(?:ay)?|thanks|thank you|cheers)\b[^?]{0,30}$/iu.test(one) && !partsWith(one);
  while (sentences.length > 1 && thanks(sentences.at(-1) ?? '')) sentences.pop();
  const last = sentences.at(-1)?.trim() ?? '';
  return last !== '' && !last.endsWith('?') && partsWith(last);
}

/** A sentence that asks for something, with a question mark or without one. */
const ASKS =
  /\?|\b(?:let me know|tell me|may i have|could you|can you|please (?:share|give|send|provide|say|hold|wait|repeat))\b/iu;

/** `text` with what may be said to somebody who is leaving: no question, and a goodbye at its end. */
export function onlyGoodbye(text: string): string {
  const kept = (text.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/gu) ?? []).filter((one) => !ASKS.test(one));
  const left = kept.join('').trim();
  if (!/\p{L}/u.test(left)) return 'Goodbye.';
  return PARTINGS.some(({ words }) => left.search(words) !== -1) ? left : `${left} Goodbye.`;
}
