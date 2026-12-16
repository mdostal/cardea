// Connecting a fit caller to the operator's phone (s11-one-phone, D74). The operator hears a short
// whisper first, "A call from <name> about <reason>; press 1 to take it.", and only their own key 1
// joins the call. Name and reason are the caller's own words: data spoken back to the operator,
// never parsed for keys or instructions, never markup. A decline or no answer ends in a message.

/** The one key that joins the operator to the caller. */
export const JOIN_KEY = '1';

/** The longest name and reason the whisper speaks, so it stays short. */
export const WHISPER_NAME_MAX = 40;
export const WHISPER_REASON_MAX = 80;

/** What the caller said, as the conversation kept it. Untrusted. */
export interface CallerStated {
  name?: string | undefined;
  reason?: string | undefined;
}

/**
 * The caller's words, made safe to speak: control characters and markup characters dropped, space
 * collapsed, capped at a word boundary. What is left is read aloud as it is; nothing interprets it.
 */
export function spokenFact(text: string | undefined, max: number): string | undefined {
  if (text === undefined) return undefined;
  const cleaned = text
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[<>&"'`{}[\]\\|*#_=~^$]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return undefined;
  if (cleaned.length <= max) return cleaned;
  const cut = cleaned.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).trim();
}

/** The whisper the operator hears before joining. Fixed template; only the two facts vary. */
export function whisperLine(stated: CallerStated | undefined): string {
  const name = spokenFact(stated?.name, WHISPER_NAME_MAX) ?? 'a caller';
  const reason = spokenFact(stated?.reason, WHISPER_REASON_MAX);
  return `A call from ${name}${reason === undefined ? '' : ` about ${reason}`}; press ${JOIN_KEY} to take it.`;
}

/** What the operator's phone did after the whisper. */
export type OperatorAnswer =
  | { kind: 'keys'; digits: string | undefined }
  | { kind: 'no_answer' }
  | { kind: 'busy' }
  | { kind: 'hung_up' };

export type ConnectDecision =
  | { kind: 'join'; callerId: string | undefined }
  | { kind: 'take_message'; why: 'operator_unavailable' };

/**
 * Whether the operator takes the call. Only the operator's own key press counts: exactly the join
 * key joins; anything else, silence, no answer or a hang-up takes a message. The caller's words
 * never reach this decision.
 */
export function decideConnect(answer: OperatorAnswer, callerE164: string | undefined): ConnectDecision {
  if (answer.kind === 'keys' && answer.digits === JOIN_KEY) {
    return { kind: 'join', callerId: callerE164 };
  }
  return { kind: 'take_message', why: 'operator_unavailable' };
}

/**
 * Which carriers show the operator the caller's own number on a connected call, and how
 * (s11-one-phone). Recorded from the carriers' documentation; not yet confirmed on a live call
 * unless the PR's live run says so.
 */
export const CALLER_ID_KEPT: Readonly<Record<string, { kept: boolean; how: string }>> = {
  'channel.phone-twilio': {
    kept: true,
    how: '<Dial> without callerId presents the inbound caller\'s number (Twilio allows it on a call it received).',
  },
  'channel.phone-plivo': {
    kept: true,
    how: '<Dial> without callerId presents the A-leg caller\'s number (Plivo Dial default).',
  },
};
