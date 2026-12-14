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
import type { MeetingSettings } from '../settings/schema.js';

export const POLICY_REASONS = [
  'trusted_organiser',
  'unknown_organiser',
  'auto_join_off',
  'no_way_in',
  'number_not_allowed',
  'daily_cap',
  'busy',
  'too_late',
  'cancelled',
] as const;
export type PolicyReason = (typeof POLICY_REASONS)[number];

/** Reasons the receptionist cannot or may not join; the policy then never answers `join`. */
export type LimitReason = Extract<
  PolicyReason,
  'no_way_in' | 'number_not_allowed' | 'daily_cap' | 'busy' | 'too_late' | 'cancelled'
>;

export type PolicyDecision =
  | { act: 'join'; reason: 'trusted_organiser' | 'unknown_organiser' }
  | { act: 'hold'; reason: 'unknown_organiser' | 'auto_join_off' | 'daily_cap' }
  | { act: 'skip'; reason: Exclude<LimitReason, 'daily_cap'> };

/** Times are milliseconds since the epoch. */
export interface PolicyInvitation {
  /** The organiser's address as the calendar gave it; a claim. */
  organiser?: string;
  startsAt: number;
  endsAt: number;
  /** What `wayInOf` made of the parsed invitation and this receptionist's joiners. */
  wayIn: 'usable' | 'no_way_in' | 'number_not_allowed';
  cancelled: boolean;
}

/** What the receptionist already has on the day of the meeting, the meeting itself left out. */
export interface PolicyDay {
  /** Meetings of that day it joined or will join. */
  joins: number;
  /** The times it is or will be in a meeting. */
  taken: readonly { startsAt: number; endsAt: number }[];
}

type LimitSettings = Pick<MeetingSettings, 'late_join_minutes' | 'max_joins_per_day'>;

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
  if (day.taken.some((other) => other.startsAt < meeting.endsAt && meeting.startsAt < other.endsAt)) return 'busy';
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
  if (settings.auto_join === 'off') return { act: 'hold', reason: 'auto_join_off' };
  const trusted = invitation.organiser !== undefined && settings.trusted_organisers.includes(invitation.organiser);
  if (trusted) return { act: 'join', reason: 'trusted_organiser' };
  return { act: settings.auto_join === 'anyone' ? 'join' : 'hold', reason: 'unknown_organiser' };
}

/** Whether this receptionist has a joiner for one of the ways in an invitation gave. */
export function wayInOf(
  parsed: { link?: unknown; dialIn?: unknown; reason?: 'no_way_in' | 'number_not_allowed' },
  ways: { link: boolean; dialIn: boolean },
): PolicyInvitation['wayIn'] {
  if ((parsed.link !== undefined && ways.link) || (parsed.dialIn !== undefined && ways.dialIn)) return 'usable';
  return parsed.reason === 'number_not_allowed' ? 'number_not_allowed' : 'no_way_in';
}
