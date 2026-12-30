// The ways into a meeting as they are read and shown (j3-meetings-store-policy-ops, meetings plan 4.7,
// 4.10). A join by hand goes through the invitation parser and the number policy, like an invitation.
// What is shown of a way in is fixed text for its platform and the last digits of a number: never the
// link, the rest of the number or the digits sent after it.
import { getCountries } from 'libphonenumber-js';
import type { MeetingPlatform } from '../contracts/meeting.js';
import { allowed } from './invite/number-policy.js';
import { type InviteResult, parseInvite } from './invite/parse.js';
import type { MeetingTarget } from './store.js';

/** The most text `meetings.join` reads: the cap of an invitation's location, which it is parsed as. */
export const HAND_JOIN_MAX = 2_000;

/** What the parser recognised in the text of a join by hand: a link, a number with digits, or both. */
export type HandWay = Pick<InviteResult, 'platform' | 'link' | 'dialIn'>;

export const PLATFORM_NAMES: Readonly<Record<MeetingPlatform, string>> = Object.freeze({
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  unknown: 'meeting',
});

/**
 * The way in of a join by hand, or undefined when the text holds none. Every country is read here, so
 * the number the operator confirms is the one they gave; `withinPolicy` then applies the receptionist's own list.
 */
export function readHandJoin(text: string): HandWay | undefined {
  const { reason, ...way } = parseInvite({ location: text }, { allowedCountries: getCountries() });
  return reason === undefined ? way : undefined;
}

/** What giving a meeting the last call of the phone account means. */
export const LAST_CALL_WARNING =
  ' It may take the last call your phone account holds: whoever calls meanwhile gets no ring.';

/** What the operator confirms: the platform or the number, never the link or the digits. */
export function handJoinConfirmation(slug: string, way: HandWay | undefined, lastCall = false): string {
  const number = way?.dialIn === undefined ? undefined : `the number ${way.dialIn.e164}`;
  const link = way?.link === undefined ? undefined : `a ${PLATFORM_NAMES[way.platform]} link`;
  const by = [link, number].filter((part) => part !== undefined).join(' or ');
  const cost = number === undefined ? '' : ' Calling a number costs money.';
  // The word is of no use where nothing is called.
  const last = lastCall && number !== undefined ? LAST_CALL_WARNING : '';
  return `Have ${slug} join a meeting now, by ${by || 'what you gave'}. It never claims to be a person.${cost}${last}`;
}

/** `way` without a number the receptionist may not call, and the policy's reason when nothing is left. */
export function withinPolicy(way: HandWay, countries: readonly string[]): InviteResult {
  const { dialIn, ...rest } = way;
  if (dialIn === undefined || allowed(dialIn.e164, countries).allowed) return way;
  return rest.link === undefined ? { ...rest, reason: 'number_not_allowed' } : rest;
}

/** A way in as it may be shown anywhere. */
export function maskedWay(
  platform: MeetingPlatform,
  target: MeetingTarget | undefined,
): { link: string | null; number: string | null } {
  const e164 = target?.dialIn?.e164;
  return {
    link: target?.link === undefined ? null : `${PLATFORM_NAMES[platform]} link (hidden)`,
    number: e164 === undefined ? null : `ends in ${e164.slice(-2)}`,
  };
}
