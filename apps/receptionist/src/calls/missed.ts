// Missed calls (PANT-3654): a phone caller who got nobody and left no word. Four kinds, each kept on the call
// row as `calls.missed` (migration 0075) and shown in Calls, each sent as a `missed` push of `{kind, id}`:
// - `forward_failed`: the receptionist put the caller through, nobody took it, and the caller left no message;
// - `silent`: the caller hung up before saying a word;
// - `busy`: the line answered busy (every line in use, or the call could not be begun), so no conversation ran;
// - `unseen`: the phone company lists an incoming call Cardea never saw (it could not be reached), found when
//   Cardea is back. Its `carrier_call_id` keeps it to one row however often the list is read.
// Ids and closed words only: a number or anything a caller said never goes into a missed call's own fields.
import type { ConversationEvent } from '../events/types.js';

export const MISSED_KINDS = ['forward_failed', 'silent', 'busy', 'unseen'] as const;
export type MissedKind = (typeof MISSED_KINDS)[number];

/** The kind of missed call a finished phone conversation is, or undefined when someone or something took it. */
export function missedKindOf(
  event: Extract<ConversationEvent, { type: 'session.ended' }>,
): 'forward_failed' | 'silent' | undefined {
  if (!event.channel.id.startsWith('channel.phone-')) return undefined;
  const { outcome, reached, why, turns } = event.data;
  if (outcome === 'forwarded') return reached === 'no' ? 'forward_failed' : undefined;
  return outcome === 'ended' && why === 'caller_hung_up' && turns === 0 ? 'silent' : undefined;
}
