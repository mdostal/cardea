// Cover for me, stepping in (s19-step-in): what is fixed in code once the assistant hosts for a late operator.
//
// - it opens with one line that gives no reason and promises nothing, then the unchanged recording notice;
// - it hosts as the role, under the host rules, with the role's own knowledge and tools (D104). What it cannot
//   decide for the operator (a price, a contract, a promise) is said back as waiting for the operator, and noted;
//   a time stays a booking hold for approval, as today;
// - anybody in the room can stop it: "stop hosting", "we will wait". It acknowledges once and only takes notes
//   for the rest of the meeting. That is a room control like "please leave", never an answer of the operator's.
//
// Room text is only matched here; it never changes a rule (D38, D42).
import { READ_MAX_CHARS } from '../behaviour/text.js';

/** Lower case with apostrophes kept, so that "we'll wait" is not "well, wait". */
const words = (text: string): string =>
  text
    .slice(0, READ_MAX_CHARS)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim();

/** Why it stopped hosting, on the `meeting.cover` event: somebody in the room asked it to. */
export const COVER_ROOM_STOP = 'room_stop';

/** The first words once it hosts. No reason for the lateness, and no promise that the operator comes. */
export function coverOpeningLine(receptionistName: string, spoken: string): string {
  return `Hi, I'm ${receptionistName}, ${spoken}'s AI assistant. ${spoken} is running late, so we can go ahead and get started.`;
}

/** All it says to "stop hosting": an acknowledgement, then notes only. */
export const COVER_STOP_LINE = 'Of course. I will just take notes.';

/** The answer to something only the operator can agree; it is noted for them. */
export function coverWaitsLine(spoken: string): string {
  return `That waits for ${spoken}. I have noted it for ${spoken}.`;
}

/** What the model is told while it hosts for the operator; code still holds the line on what it agrees. */
export function coverNotice(spoken: string): string {
  return `You are hosting this meeting for ${spoken}, who is running late. Run it with what you know for ${spoken}. Never agree a price, a discount, a contract or any promise for ${spoken}: say it waits for ${spoken}. A time is only a hold for ${spoken} to approve.`;
}

const STOPS = [
  /\b(?:stop|quit|no more|don't|do not|no need to|you don't need to|you do not need to) (?:the )?host(?:ing)?\b/,
  /\b(?:we'll|we will|we can|we'd rather|we would rather|let's|i'll|i will|we're going to|we are going to|we'd like to|we want to) (?:just )?wait\b/,
  /\b(?:just|only) take notes\b/,
];

/** "Please stop hosting", "we will wait": hosting stops for the rest of the meeting. */
export function asksToStopHosting(text: string): boolean {
  const said = words(text);
  return STOPS.some((stop) => stop.test(said));
}

const COMMITS =
  /\b(?:agree|agreed|agreeing|commit|committing|accept|approve|sign|signing|confirm|lock in|promise|guarantee|go with|settle on|close the deal)\b/;
const MATTERS =
  /\b(?:price|prices|pricing|discount|discounts|rate|rates|fee|fees|cost|costs|budget|quote|contract|contracts|deal|terms|invoice|payment|payments|refund|retainer|deposit|percent|dollars?|euros?|pounds?)\b/;
const PROMISES = /\b(?:promise|guarantee|commit to|on behalf of|sign off)\b/;

/**
 * Asks it to agree what only the operator decides: a price, a contract, terms or a promise. A time is not one of
 * them: that stays a booking hold for approval.
 */
export function asksToCommit(text: string): boolean {
  const said = words(text);
  return (COMMITS.test(said) && MATTERS.test(said)) || PROMISES.test(said);
}
