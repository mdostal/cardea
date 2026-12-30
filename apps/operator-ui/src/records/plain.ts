// Plain words for where a conversation ran and how it ended (PANT-3419). Ids such as `channel.local`, runtime and
// model ids and the rules hash stay out of the headline; screens put them in a closed "Technical details" part.
// Everything here is built from trusted codes only; caller text never passes through it.
import type { CallOutcome, CallRecord, CallSummary } from '../api/operations';
import { knownChannel, targetLabel, words } from '../live/text';

/** Where the conversation ran: "Phone call", "Test talk", "Meeting", "Email". */
export function channelName(call: Pick<CallSummary, 'channel_id' | 'path'>): string {
  const known = knownChannel(call.channel_id);
  if (known && call.path !== 'meeting') return known;
  switch (call.path) {
    case 'phone':
      return 'Phone call';
    case 'meeting':
      return 'Meeting';
    case 'browser_voice':
    case 'terminal':
      return 'Test talk';
    default:
      break;
  }
  if (/phone|carrier|telnyx|twilio|plivo|sip/i.test(call.channel_id)) return 'Phone call';
  return 'Conversation';
}

/** How it ended, in a word or two: "Finished", "Put through", "Message taken", "Ended: caller hung up". */
export function outcomeWords(outcome: CallOutcome): string {
  switch (outcome.kind) {
    case 'forwarded':
      if (outcome.reached === 'no') return `Put through to ${targetLabel(outcome.targetId)}, not reached`;
      return `Put through to ${targetLabel(outcome.targetId)}`;
    case 'message_taken':
      return 'Message taken';
    default:
      if (!outcome.why || outcome.why === 'completed') return 'Finished';
      return `Ended: ${words(outcome.why)}`;
  }
}

/** A missed call's kind in words (PANT-3654); empty for a call that is not missed. */
export function missedWords(missed: CallSummary['missed']): string {
  switch (missed) {
    case 'forward_failed':
      return 'Missed: put through, nobody answered';
    case 'silent':
      return 'Missed: hung up before a word';
    case 'busy':
      return 'Missed: line busy';
    case 'our_failure':
      return 'Missed: something of ours broke';
    case 'unseen':
      return 'Missed: Cardea could not be reached';
    default:
      return '';
  }
}

/** The recording state in words. */
export function recordingWords(state: CallSummary['recording_state']): string {
  return { on: 'Recorded', off: 'Not recorded', stopped: 'Recording stopped part way' }[state] ?? 'Not known';
}

const minuteOf = (ms: number): number => Math.floor(ms / 60_000) + 1;

/** Lines of the meeting service's own transcript stand in the gap (PANT-4312); each of them says so. */
const FILLED = "What was said then is from the meeting service's own transcript.";

/**
 * What is missing from a meeting's transcript, one line for each time: Cardea was out of it (PANT-4247), or was there
 * and heard nobody (PANT-4301), then as times on the clock like the notes say it.
 */
export function gapWords(
  { from_ms, to_ms, why }: CallRecord['gaps'][number],
  startedAt: string,
  filled = false,
): string {
  if (why === 'not_heard') {
    const at = (ms: number) =>
      new Date(Date.parse(startedAt) + ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `Nothing heard from ${at(from_ms)} to ${to_ms === null ? 'the end' : at(to_ms)}.${filled ? ` ${FILLED}` : ''}`;
  }
  const from = minuteOf(from_ms);
  if (to_ms === null)
    return `Cardea dropped out in minute ${from} and did not get back in. ${filled ? FILLED : 'Anything said later is missing.'}`;
  const to = minuteOf(to_ms);
  const when = from === to ? `in minute ${from}` : `from minute ${from} to minute ${to}`;
  return `Cardea was out of the meeting ${when}. ${filled ? FILLED : 'What was said then is missing.'}`;
}
