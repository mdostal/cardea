// What a receptionist's stored settings say about joining, read afresh for every decision
// (j3-invite-auto-join): a change made in another process counts at the next look at the calendar.
import { type MeetingSettings, meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { dialInCountries, type JoinerKinds, joinerChoices, usableWays } from './joiners.js';
import type { PolicyInvitation } from './policy.js';
import { wayInOf } from './policy.js';
import type { MeetingOccurrence } from './store.js';
import { withinPolicy } from './ways.js';

export interface JoinRules {
  settings: MeetingSettings;
  /** The countries a dial-in number may be in. */
  countries: readonly string[];
  /** How many meetings its ways in by link hold at once; undefined where only the setting limits them. */
  linkSeats?: number;
  /** Whether the receptionist has a way in for what a stored or parsed meeting gives. */
  wayIn(way: Pick<MeetingOccurrence, 'platform'> & MeetingOccurrence['target']): PolicyInvitation['wayIn'];
}

export function joinRulesOf(document: SettingsDocument, kinds: JoinerKinds): JoinRules {
  const countries = dialInCountries(document);
  const ways = usableWays(document, kinds);
  const byLink = joinerChoices(document, kinds).filter(({ kind }) => kind !== 'dial_in');
  // Google Meet in Chrome is one browser with one person's session: one meeting at a time.
  const oneSeat = byLink.length > 0 && byLink.every(({ kind }) => kind === 'browser');
  return {
    ...(oneSeat ? { linkSeats: 1 } : {}),
    settings: meetingsOf(document),
    countries,
    wayIn: (way) => wayInOf(withinPolicy(way, countries), ways),
  };
}
