// Abuse in a meeting (PANT-4925): what counts as abuse aimed at the receptionist, and what confirms it after it
// asked whether it heard right. The captions mishear thick accents ("vacuum salesman" written as a curse), so one
// abusive turn is only ever asked about; a second one, or a plain yes to the question, ends its part in the call.
import { plain } from './text.js';

/** Curses that are abuse wherever they stand. */
const CURSE =
  /\b(?:fuck(?:s|ed|er|ers|ing|in|off)?|motherfuck\w*|fck|fuk|shit(?:head|heads|ty)?|bitch(?:es)?|bastards?|assholes?|arseholes?|cunts?|dickheads?|pricks?|twats?|wankers?|dipshits?)\b/;
/** Insults and threats that are abuse when they are aimed at somebody. */
const AIMED =
  /\b(?:(?:you|youre|you are|ur|your a|what a|such an?) (?!not |never )(?:\w+ )?(?:idiot|moron|imbecile|stupid|dumb|useless|pathetic|worthless|loser|piece of (?:junk|garbage|trash))|screw you|go to hell|piss off|go die|(?:go )?kill yourself|(?:i will|ill|im going to|im gonna) (?:kill|hurt|find) you)\b/;

/** True when a turn is abusive: a curse, or an insult or threat aimed at somebody. */
export function isAbusive(text: string): boolean {
  const said = plain(text);
  return CURSE.test(said) || AIMED.test(said);
}

/** Saying that it heard right: "You heard me", "I said what I said". */
const STANDS_BY = String.raw`(?:you heard (?:me|that|it|right)(?: right| correctly| fine)?|i said (?:what i said|it|that)|i meant (?:it|that|every word)|i did|i do|thats (?:right|what i said))`;
const CONFIRMS = new RegExp(
  String.raw`^(?:(?:yes|yeah|yep|yup|yea|correct|exactly|absolutely|damn right)(?: ${STANDS_BY})*|${STANDS_BY}(?: ${STANDS_BY})*)$`,
);

/**
 * True when the answer to "did I hear that right?" says yes: "Yes", "Yeah, you heard me". An answer that says no,
 * says sorry or says what they meant instead confirms nothing, and neither does a turn that goes on with the call.
 */
export const confirmsAbuse = (text: string): boolean => CONFIRMS.test(plain(text));
