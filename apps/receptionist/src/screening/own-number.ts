// "The number I called from is the best one" (PANT-4152): the caller chose their own number for the call back. The
// model is never told a caller's number (D157), so code keeps it with the message and says it back digit by digit,
// and only to a caller who chose it for the call back. From then on it is as if they had said it aloud themselves.
import { parsePhoneNumberFromString } from 'libphonenumber-js';

const POINTS = [
  /\b(?:this|the same|that same|my current) (?:same |phone |cell |mobile )?(?:number|line)\b/i,
  /\b(?:number|one|line|phone)\b[^.?!]{0,20}\b(?:i|i'm|i am|i've|we|we're)\b[^.?!]{0,12}\b(?:call(?:ed|ing)?|phon(?:ed|ing)|r[au]ng|ringing|dial(?:ed|led|ing|ling))\b/i,
  /\bthe (?:number|one)\b[^.?!]{0,12}\byou(?:'ve| have)? (?:already )?(?:see|got|have)\b/i,
  /\bcaller id\b/i,
];
/** "Which number am I calling from?" asks for it and chooses nothing: whoever only asks is not told (D157). */
const QUESTION = /[^.?!]*\b(?:what|which|whose)\b[^.?!]*\?/gi;
/** The caller means the number their call came from. */
export const pointsAtOwnNumber = (said: string): boolean => {
  const plain = said.replaceAll('’', "'").replace(QUESTION, ' ');
  return POINTS.some((one) => one.test(plain));
};

const ASKS =
  /\b(?:(?:what|which) (?:phone )?number (?:do|did|have|has) you|do you (?:have|see) my (?:phone )?number|(?:read|say|repeat) (?:me )?(?:that|it|my number|the number)(?: back)?(?: to me)?\b[^.!]*\?)/i;
/** The caller asks which number was written down. */
export const asksForOwnNumber = (said: string): boolean => ASKS.test(said.replaceAll('’', "'"));

/** Three or four digits at a time with a pause between them, each said on its own. */
export function digitByDigit(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  const national = parsed?.nationalNumber ?? e164.replace(/\D/g, '');
  const groups =
    parsed?.countryCallingCode === '1' && national.length === 10
      ? [national.slice(0, 3), national.slice(3, 6), national.slice(6)]
      : [...(parsed ? [`${parsed.countryCallingCode}`] : []), ...(national.match(/\d{1,3}(?!\d$)|\d+/g) ?? [])];
  return groups.map((group) => [...group].join(' ')).join(', ');
}

export const haveNumber = (e164: string): string => `I have your number as ${digitByDigit(e164)}.`;
/** Their number did not come with the call. */
export const NUMBER_WITHHELD = 'I cannot see your number on this call. What number should I write down?';

/** At least this many digits make a number that can be called. */
const digitsIn = (text: string | undefined) => text?.match(/\d/g)?.length ?? 0;

export interface OwnNumber {
  /** Something they said meant the number they call from. */
  chosen(): boolean;
  /** A turn of theirs was heard: the reply as it should be said. */
  reply(text: string, party: string): string;
  /** Said once in place of the goodbye of a message: the number they pointed at, or the ask for one that is hidden. */
  beforeMessage(message: { callbackNumber?: string }, party: string): string | undefined;
  /** The message with the number they pointed at. */
  complete<M extends { callbackNumber?: string }>(message: M): M;
}

/** `from`: the number the call came from, null when it is withheld. `said`: everything they said so far. */
export function ownNumber(from: string | null, said: readonly string[]): OwnNumber {
  const gave = () => said.some((text) => digitsIn(text) >= 7);
  const chosen = () => said.some(pointsAtOwnNumber);
  let readBack = false;
  const have = (number: string) => {
    readBack = true;
    return haveNumber(number);
  };
  return {
    chosen,
    reply(text, party) {
      const points = pointsAtOwnNumber(party);
      if (!points && !(asksForOwnNumber(party) && chosen() && !gave())) return text;
      if (from === null) return points && !gave() ? NUMBER_WITHHELD : text;
      return digitsIn(text) >= 7 ? text : `${have(from)} ${text}`.trim();
    },
    beforeMessage(message, party) {
      if (digitsIn(message.callbackNumber) >= 7 || !(chosen() || pointsAtOwnNumber(party))) return undefined;
      if (from === null) return gave() ? undefined : NUMBER_WITHHELD;
      return readBack ? undefined : `${have(from)} Is there anything else?`;
    },
    complete: (message) =>
      from !== null && chosen() && digitsIn(message.callbackNumber) < 7
        ? { ...message, callbackNumber: from }
        : message,
  };
}
