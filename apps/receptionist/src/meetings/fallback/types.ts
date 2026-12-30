// Notetaker fallback (PANT-2763, D97): when the notetaker is out of a meeting, the operator is offered
// local capture of it, once. Three kinds of signal say so:
//
// - Cardea's own joiner: kept at the door (`not_admitted`), removed (`removed`, `asked_to_leave`), or
//   the meeting `ended` while it is still on the calendar (`ended_early`), or its connection dropped and
//   the one rejoin did not get back in (`dropped`, PANT-2764), or no way in worked and recording on this
//   computer is next in the order for its service (`no_way_in`, PANT-4311).
// - The notetaker adapter, where its provider says whether its bot is in the meeting (`notetaker_*`).
// - The operator, with one tap from the operator UI or a command from the phone (`reported_*`).
//
// A removal, or a refusal at the door, is an objection (D97): room audio of that meeting is never
// captured afterwards, and D51 has no override. A signal never opens audio: it only sends the offer.
// The operator answers by starting a capture (meetings.capture.start) or dismissing the offer.

import type { NotetakerPresence } from '../../contracts/notes-source.js';

export type { NotetakerPresence };

export const FALLBACK_SIGNALS = [
  'not_admitted',
  'removed',
  'ended_early',
  'dropped',
  'no_way_in',
  'notetaker_removed',
  'notetaker_not_admitted',
  'notetaker_not_invited',
  'reported_removed',
  'reported_not_invited',
] as const;
export type FallbackSignal = (typeof FALLBACK_SIGNALS)[number];

/** The signals that count as an objection: someone in the meeting removed the notetaker or kept it out. */
export const OBJECTION_SIGNALS: readonly FallbackSignal[] = Object.freeze([
  'not_admitted',
  'removed',
  'notetaker_removed',
  'notetaker_not_admitted',
  'reported_removed',
]);

export const isObjection = (signal: FallbackSignal): boolean => OBJECTION_SIGNALS.includes(signal);

/** What the operator reports with one tap: the notetaker was removed, or was never invited. */
export const FALLBACK_REPORTS = ['removed', 'not_invited'] as const;
export type FallbackReport = (typeof FALLBACK_REPORTS)[number];

/** What the operator did with an offer: started their voice notes, started a full capture, or dismissed it. */
export const FALLBACK_ANSWERS = ['voice_notes', 'capture', 'dismissed'] as const;
export type FallbackAnswer = (typeof FALLBACK_ANSWERS)[number];

/** The signal a notetaker adapter's answer gives, if any. */
export function presenceSignal(presence: NotetakerPresence): FallbackSignal | undefined {
  if (presence === 'removed') return 'notetaker_removed';
  if (presence === 'not_admitted') return 'notetaker_not_admitted';
  if (presence === 'not_invited') return 'notetaker_not_invited';
  return undefined;
}

/**
 * The signal a run of Cardea's own joiner leaves, from how it left: kept out, removed, dropped without
 * getting back in, or the meeting ended before its calendar end. Any other way out (its outcome, the
 * scheduled end, the operator) is none. A removal is never rejoined: it is the host's decision.
 */
export function joinerSignal(
  meeting: { state: string; reason: string | null; endsAt: string },
  nowMs: number,
  /** `this_computer` is in the order of this service (PANT-4311): it is asked about once nothing else got in. */
  nextIsHere = false,
): FallbackSignal | undefined {
  // Nobody answered at the door is no person's no for the other ways in, and still is one for the sound of the room.
  if (meeting.reason === 'not_admitted' || meeting.reason === 'waited_out') return 'not_admitted';
  if (meeting.reason === 'removed' || meeting.reason === 'asked_to_leave') return 'removed';
  if (meeting.state === 'ended' && meeting.reason === 'ended' && nowMs < Date.parse(meeting.endsAt)) {
    return 'ended_early';
  }
  // The runner already rejoined once after a drop; a run that still ended `lost` did not get back in.
  if (meeting.state === 'ended' && meeting.reason === 'lost') return 'dropped';
  // Something of yours is in there already, or somebody said no: nothing is asked for this one.
  if (meeting.reason === 'already_there' || meeting.reason === 'kept_out') return undefined;
  if (nextIsHere && meeting.state === 'failed' && meeting.reason !== 'locked' && meeting.reason !== 'cancelled')
    return 'no_way_in';
  return undefined;
}

const SIGNAL_TEXT: Readonly<Record<FallbackSignal, (slug: string, id: string) => string>> = Object.freeze({
  not_admitted: (slug, id) =>
    `${slug} was not let into meeting ${id}. Only the organiser can let it in, and it does not try again.`,
  removed: (slug, id) => `${slug} was removed from meeting ${id}.`,
  ended_early: (slug, id) => `Meeting ${id} ended for ${slug} before its calendar end.`,
  dropped: (slug, id) => `${slug} lost its connection to meeting ${id} and could not get back in.`,
  no_way_in: (slug, id) => `${slug} found no way into meeting ${id}.`,
  notetaker_removed: (_, id) => `The notetaker was removed from meeting ${id}.`,
  notetaker_not_admitted: (_, id) => `The notetaker was not let into meeting ${id}.`,
  notetaker_not_invited: (_, id) => `The notetaker was not invited to meeting ${id}.`,
  reported_removed: (_, id) => `You said the notetaker was removed from meeting ${id}.`,
  reported_not_invited: (_, id) => `You said the notetaker was not invited to meeting ${id}.`,
});

/**
 * The one line the operator is sent. It names the receptionist and the meeting id, never the title, a
 * name or a link (D60), and says what may be opened: after an objection, only the operator's own voice
 * notes and the meeting chat from their own tab.
 */
export function offerLine(slug: string, id: string, signal: FallbackSignal, objection: boolean): string {
  const head = `${SIGNAL_TEXT[signal](slug, id)} Capture locally?`;
  const chat = ` The meeting chat comes from your own tab: run scripts/observe-meet.mjs for ${slug} ${id} (docs/live-meet-chat.md).`;
  return objection
    ? `${head} That counts as an objection, so no room audio is captured. Your own voice notes: cardea meetings capture start ${slug} ${id} --tracks mic.${chat}`
    : `${head} Nothing starts until you say so: tell everyone in the meeting, then cardea meetings capture start ${slug} ${id} --notice chat.${chat}`;
}
