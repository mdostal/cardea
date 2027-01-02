// What a receptionist's stored settings say about joining, read afresh for every decision
// (j3-invite-auto-join): a change made in another process counts at the next look at the calendar.
import type { MeetingPlatform } from '../contracts/meeting.js';
import { type MeetingSettings, meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { dialInCountries, type JoinerKinds, joinerChoices, usableWays } from './joiners.js';
import { phoneKeyOf } from './notes-for.js';
import { operatorAddresses } from './operator-there.js';
import type { PolicyInvitation, Ways } from './policy.js';
import { wayInOf } from './policy.js';
import type { MeetingOccurrence } from './store.js';
import { withinPolicy } from './ways.js';

export interface JoinRules {
  settings: MeetingSettings;
  /** The addresses an invitation may name the operator by (PANT-4525). */
  operatorAddresses: readonly string[];
  /** The countries a dial-in number may be in. */
  countries: readonly string[];
  /** How many meetings its ways in by link hold at once; undefined where only the setting limits them. */
  linkSeats?: number;
  /** "Take notes in my meetings" also takes those it can only call (`meetings.dial_in.notes`, PANT-4256). */
  notesByPhone: boolean;
  /** Whether joining would take the last call its phone account holds: by the number alone, on an account of one. */
  takesLastCall(way: Pick<MeetingOccurrence, 'platform'> & MeetingOccurrence['target']): boolean;
  /** Whether it has a way to any meeting that switch could be for. */
  notesPossible: boolean;
  /**
   * How "Take notes in my meetings" names this meeting, or undefined where it has nothing to go by. `notes`: whether the
   * services the operator approved for it take this one in (PANT-4311); absent while they chose none.
   */
  forNotes(
    way: Pick<MeetingOccurrence, 'platform'> & MeetingOccurrence['target'],
  ): { link: string; byPhone?: true; notes?: boolean } | undefined;
  /** Whether the receptionist has a way in for what a stored or parsed meeting gives. */
  wayIn(way: Pick<MeetingOccurrence, 'platform'> & MeetingOccurrence['target']): PolicyInvitation['wayIn'];
}

/**
 * `callsAtOnce`: how many calls the phone account holds (install setting `phone_calls_at_once`), where that counts.
 * `account`: the Google account this install is connected to.
 */
export function joinRulesOf(
  document: SettingsDocument,
  kinds: JoinerKinds,
  { callsAtOnce, account }: { callsAtOnce?: number | undefined; account?: string | null } = {},
): JoinRules {
  const countries = dialInCountries(document);
  const settings = meetingsOf(document);
  const usable = new Map<MeetingPlatform | undefined, Ways>();
  const waysOf = (platform?: MeetingPlatform): Ways => {
    const known = usable.get(platform) ?? usableWays(document, kinds, platform);
    usable.set(platform, known);
    return known;
  };
  const byLink = joinerChoices(document, kinds).filter(({ kind }) => kind !== 'dial_in');
  // Google Meet in Chrome is one browser with one person's session: one meeting at a time.
  const oneSeat = byLink.length > 0 && byLink.every(({ kind }) => kind === 'browser');
  return {
    ...(oneSeat ? { linkSeats: 1 } : {}),
    settings,
    operatorAddresses: operatorAddresses(document, account === undefined ? [] : [account]),
    countries,
    notesByPhone: waysOf().dialIn && settings.dial_in.notes,
    notesPossible:
      settings.notes_services === undefined
        ? waysOf('google_meet').link || (waysOf().dialIn && settings.dial_in.notes)
        : settings.notes_services.some((one) => {
            const ways = waysOf(one);
            return ways.link || (ways.dialIn && settings.dial_in.notes) || ways.afterwards === true;
          }),
    forNotes: ({ platform, link: url, dialIn }) => {
      const { notes_services: services } = settings;
      const ways = waysOf(platform);
      const listed = services?.some((one) => one === platform) === true;
      // Calling costs money, so that switch decides alone: a service on the list is no yes to it.
      const calls = ways.dialIn && settings.dial_in.notes;
      const link = url ?? (calls ? phoneKeyOf(dialIn) : undefined);
      if (link === undefined) return undefined;
      const phone = dialIn !== undefined && calls;
      // Another service than the four has no approval of its own: by phone it goes as `dial_in.notes` says.
      if (services === undefined || platform === 'unknown')
        return { link, ...(phone && platform !== 'google_meet' ? { byPhone: true } : {}) };
      const byLink = url !== undefined && (ways.link || ways.afterwards === true);
      return { link, notes: listed && (byLink || phone), ...(listed && phone && !byLink ? { byPhone: true } : {}) };
    },
    takesLastCall: ({ platform, link, dialIn }) =>
      callsAtOnce !== undefined &&
      callsAtOnce < 2 &&
      document.adapters.channel?.id === 'channel.phone-plivo' &&
      dialIn !== undefined &&
      waysOf(platform).dialIn &&
      (link === undefined || !waysOf(platform).link),
    wayIn: (way) => wayInOf(withinPolicy(way, countries), waysOf(way.platform)),
  };
}
