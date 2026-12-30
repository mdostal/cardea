// Does an opening line already say that notes are taken, and how to stop that (PANT-4526)? The operator writes that
// line, or picks it, and nobody wants to hear the same thing twice. Code judges it by fixed forms: "I take notes for
// the studio; say 'stop recording' and I stop." A line that only sounds like it ("I love taking notes") is none, and
// in doubt the notice is said.
import { detectStopRequest } from '../../recording/stop-detector.js';
import { clauses, plain } from './text.js';
import { isQuestion, sentencesOf } from './turns.js';

const MODEST = '(?:am|will|also|just|only|simply|now|here|be)';
const KEEPS = '(?:take|taking|keep|keeping|write|writing)';
const NOTES = '(?:the |some |your |my )?(?:meeting )?(?:notes|minutes)';
/** What may follow: for whom, of what or where. "I take notes sometimes" is not a notice. */
const GOES_ON = '(?=$| (?:for|of|in|during|on|about|from|throughout|here|today|while|as|so|and|too|now)\\b)';
const NOT_SURE = /\b(?:if|unless|when|sometimes|maybe|may|might|could|would|never|not|no|dont|wont|cant)\b/;
const TELLS_HOW = /\b(?:say|tell me(?: to)?|ask me to)\s+["'“”‘’]*\s*([a-z][a-z ]*)/gi;

/** The sentences of `line` that tell both, that notes are taken and the words that stop it; undefined without both. */
export function noticeIn(line: string, names: readonly string[]): string[] | undefined {
  const who = ['i', 'im', 'ill', ...names.map(plain).filter((name) => name !== '')].join('|');
  const takes = new RegExp(`(?:^|^(?:and|also) |^.{1,80} and )(?:${who}) (?:${MODEST} )*${KEEPS} ${NOTES}${GOES_ON}`);
  const told = sentencesOf(line).filter((sentence) => !isQuestion(sentence));
  const tells = (sentence: string) => clauses(sentence).some((part) => takes.test(part) && !NOT_SURE.test(part));
  // What it tells them to say has to be what code hears as "stop".
  const stops = (sentence: string) =>
    [...sentence.matchAll(TELLS_HOW)].some(([, words = '']) => detectStopRequest(words.replace(/\band\b.*$/i, '')));
  return told.some(tells) && told.some(stops) ? told.filter((one) => tells(one) || stops(one)) : undefined;
}
