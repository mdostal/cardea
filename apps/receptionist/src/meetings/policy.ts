// The join policy (j3-meetings-store-policy-ops, meetings plan 4.7): whether the receptionist walks
// into a meeting by itself. One pure function, with no model, no clock of its own and no network.
//
// - Anyone can send an invitation, and its organiser is what the invitation says. So the default joins
//   by itself only for an address the operator listed, compared as a whole string; every other
//   invitation is held for the operator.
// - The type below has no title, description or display name. Text in an invitation cannot argue for
//   itself, because nothing here can read it.
// - The limits come first and apply to every join: one the operator approved and one they asked for by
//   hand too.
import type { PolicyReason } from '../contracts/meeting.js';
import type { MeetingSettings } from '../settings/schema.js';

/** Reasons the receptionist cannot or may not join; the policy then never answers `join`. */
export type LimitReason = Extract<
  PolicyReason,
  'no_way_in' | 'number_not_allowed' | 'dial_in_off' | 'daily_cap' | 'busy' | 'too_late' | 'cancelled'
>;

export type PolicyDecision =
  | { act: 'join'; reason: 'trusted_organiser' | 'unknown_organiser' }
  | { act: 'hold'; reason: 'unknown_organiser' | 'auto_join_off' | 'daily_cap' | 'no_line_free' }
  | { act: 'skip'; reason: Exclude<LimitReason, 'daily_cap'> };

/** `dial_in_off`: it has a number, and calling meetings is not allowed to this receptionist (PANT-4256). */
export type WayIn = 'usable' | 'no_way_in' | 'number_not_allowed' | 'dial_in_off';

/** The ways in a receptionist has now. */
export interface Ways {
  link: boolean;
  dialIn: boolean;
  /** Nothing has to go in: the service's own transcript is fetched when it is over (PANT-4312). */
  afterwards?: boolean;
  /** Its phone line could call a meeting, and the operator has not allowed it. */
  dialInOff?: boolean;
}

/** Times are milliseconds since the epoch. */
export interface PolicyInvitation {
  /** The organiser's address as the calendar gave it; a claim. */
  organiser?: string;
  startsAt: number;
  endsAt: number;
  /** What `wayInOf` made of the parsed invitation and this receptionist's joiners. */
  wayIn: WayIn;
  cancelled: boolean;
  /** Its only way in is a phone call, and that call is the last one the account holds (PANT-4256). */
  takesLastCall?: boolean;
}

/** What the receptionist already has on the day of the meeting, the meeting itself left out. */
export interface PolicyDay {
  /** Meetings of that day it joined or will join. */
  joins: number;
  /** The times it is or will be in a meeting. */
  taken: readonly { startsAt: number; endsAt: number }[];
}

type LimitSettings = Pick<MeetingSettings, 'late_join_minutes' | 'max_joins_per_day'> & {
  max_concurrent_meetings?: number;
};

/** The limit that stops a join, or undefined. What can never be joined is named before what is full. */
export function limitOf(
  meeting: Omit<PolicyInvitation, 'organiser'>,
  settings: LimitSettings,
  day: PolicyDay,
  now: number,
): LimitReason | undefined {
  if (meeting.cancelled) return 'cancelled';
  if (meeting.wayIn !== 'usable') return meeting.wayIn;
  if (now > meeting.startsAt + settings.late_join_minutes * 60_000 || now >= meeting.endsAt) return 'too_late';
  const maxConcurrent = settings.max_concurrent_meetings ?? 1;
  const overlapping = day.taken.filter(
    (other) => other.startsAt < meeting.endsAt && meeting.startsAt < other.endsAt,
  ).length;
  if (overlapping >= maxConcurrent) return 'busy';
  if (day.joins >= settings.max_joins_per_day) return 'daily_cap';
  return undefined;
}

/** Join by itself, hold for the operator, or skip. */
export function decide(
  invitation: PolicyInvitation,
  settings: LimitSettings & Pick<MeetingSettings, 'auto_join' | 'trusted_organisers'>,
  day: PolicyDay,
  now: number,
): PolicyDecision {
  const limit = limitOf(invitation, settings, day, now);
  if (limit === 'daily_cap') return { act: 'hold', reason: limit };
  if (limit !== undefined) return { act: 'skip', reason: limit };
  if (invitation.takesLastCall === true) return { act: 'hold', reason: 'no_line_free' };
  if (settings.auto_join === 'off') return { act: 'hold', reason: 'auto_join_off' };
  const trusted = invitation.organiser !== undefined && settings.trusted_organisers.includes(invitation.organiser);
  if (trusted) return { act: 'join', reason: 'trusted_organiser' };
  return { act: settings.auto_join === 'anyone' ? 'join' : 'hold', reason: 'unknown_organiser' };
}

/** Whether this receptionist has a joiner for one of the ways in an invitation gave. */
export function wayInOf(
  parsed: { link?: unknown; dialIn?: unknown; reason?: 'no_way_in' | 'number_not_allowed' },
  ways: Ways,
): WayIn {
  if (
    (parsed.link !== undefined && (ways.link || ways.afterwards === true)) ||
    (parsed.dialIn !== undefined && ways.dialIn)
  )
    return 'usable';
  if (parsed.dialIn !== undefined && ways.dialInOff === true) return 'dial_in_off';
  return parsed.reason === 'number_not_allowed' ? 'number_not_allowed' : 'no_way_in';
}
