// The way one meeting is gone into, in the operator's words (PANT-4299, s45-shown): which way it is, what it can do
// there, why nothing earlier in the order is used, and what would give a way in where there is none. Before the
// meeting it is worked out from the settings and what the invitation holds; while it runs it is the way it is in by.
// Fixed words only: nothing from the invitation, no link and no number.
import type { SettingsDocument, WayKind } from '../settings/schema.js';
import { allowed } from './invite/number-policy.js';
import { dialInCountries, dialInNotAllowed, isLiveWay, type JoinerKinds, orderFor, wayChoices } from './joiners.js';
import type { MeetingTarget, StoredMeeting } from './store.js';
import type { StoredTry } from './way-claims.js';
import { cameText, ONLY_LISTENS_TEXT } from './ways-list.js';

export interface WayAbilities {
  hears: boolean;
  speaks: boolean;
  /** It knows who said what. */
  names: boolean;
}

/** What each way can do in a meeting. A joiner's own `abilities.labels_speakers` agrees with it (its test). */
export const WAY_ABILITIES: Readonly<Record<WayKind, WayAbilities>> = Object.freeze({
  browser: { hears: true, speaks: true, names: true },
  dial_in: { hears: true, speaks: true, names: false },
  hosted: { hears: true, speaks: true, names: true },
  feed: { hears: true, speaks: false, names: true },
  this_computer: { hears: true, speaks: false, names: false },
  afterwards: { hears: false, speaks: false, names: true },
});

export interface WayIn extends WayAbilities {
  /** Null: there is none. */
  way: WayKind | null;
  /** It waits at the door now: somebody has to let it in. */
  atDoor: boolean;
  says: string;
  /** The ways before it in the order, and why each is not used. */
  passed: { way: WayKind; says: string }[];
  /** What would give it one; empty where it has one. */
  helps: string[];
}

const SAYS: Readonly<Record<WayKind, string>> = {
  browser: 'It joins by the link, in a browser of its own. It hears, it can speak, and it knows who says what.',
  dial_in:
    "It calls the meeting's phone number. It hears and can speak, but does not know who says what: all come over one line.",
  hosted: 'A meeting bot service joins by the link. It hears, it can speak, and it knows who says what.',
  feed: "It reads the meeting's own live feed. It hears and knows who says what, but cannot speak.",
  this_computer: 'It listens on this computer. It cannot speak and does not know who says what.',
  afterwards:
    "It is not in the meeting. Afterwards it reads the service's own transcript, with the names, if the service made one.",
};

const NONE = 'This receptionist has no way into this meeting.';
const AT_DOOR = 'It waits at the door. The organiser of the meeting has to let it in; it only waits.';

const START_HERE =
  'Press Start a meeting on the Meetings page when it begins: you go in yourself, and Cardea listens on this computer.';

export interface WayInFacts {
  document: SettingsDocument;
  kinds: JoinerKinds;
  meeting: Pick<StoredMeeting, 'platform' | 'state' | 'reason' | 'wayIn' | 'joinerId'>;
  /** Its link and number, while they are kept. */
  target: MeetingTarget | undefined;
  /** Only notes are taken in it, so a way that only listens will do. */
  onlyNotes: boolean;
  /** Of the attempt it is at now. */
  tries: readonly StoredTry[];
}

const isWay = (way: string): way is WayKind => Object.hasOwn(SAYS, way);

/** While it is at it: the way it takes now, and what came of the ones before. */
function wayNow({ kinds, meeting, tries }: WayInFacts): WayIn | undefined {
  const way = meeting.joinerId === null ? undefined : kinds(meeting.joinerId);
  if (way === undefined) return undefined;
  const atDoor = meeting.state === 'joining' && tries.at(-1)?.came === 'waiting';
  const passed = new Map<WayKind, string>();
  for (const { way: tried, came } of tries) {
    const kind = isWay(tried) ? tried : kinds(tried);
    if (kind !== undefined && kind !== way && came !== 'joined' && came !== 'waiting') passed.set(kind, cameText(came));
  }
  return {
    way,
    ...WAY_ABILITIES[way],
    atDoor,
    says: atDoor ? `${SAYS[way]} ${AT_DOOR}` : SAYS[way],
    passed: [...passed].map(([one, says]) => ({ way: one, says })),
    helps: [],
  };
}

function wayPlanned({ document, kinds, meeting, target, onlyNotes }: WayInFacts): WayIn {
  const { platform, wayIn } = meeting;
  const there = new Set(wayChoices(document, kinds, platform).map(({ kind }) => kind));
  const hasLink = wayIn === 'link' || wayIn === 'both';
  const hasNumber = wayIn === 'dial_in' || wayIn === 'both';
  const mayCall = target?.dialIn
    ? allowed(target.dialIn.e164, dialInCountries(document)).allowed
    : meeting.reason !== 'number_not_allowed';
  const callsOff = dialInNotAllowed(document, kinds, platform);

  const why = (way: WayKind): string | undefined => {
    if (way === 'this_computer') return 'It never starts by itself: you start it, or are asked.';
    if (way === 'dial_in' && callsOff) return "it may not call a meeting's phone number yet";
    if (!there.has(way)) return cameText('not_set_up');
    if (way === 'dial_in') {
      if (!hasNumber) return 'the invitation has no phone number';
      return mayCall ? undefined : cameText('number_not_allowed');
    }
    if (!hasLink) return 'the invitation has no link';
    return way === 'feed' && !onlyNotes ? ONLY_LISTENS_TEXT : undefined;
  };

  const passed: WayIn['passed'] = [];
  for (const way of orderFor(document, platform)) {
    const says = why(way);
    if (says === undefined)
      return {
        way,
        ...WAY_ABILITIES[way],
        atDoor: false,
        says: SAYS[way],
        passed,
        helps: isLiveWay(way) ? [] : [START_HERE],
      };
    passed.push({ way, says });
  }

  const helps: string[] = [];
  if (!hasNumber)
    helps.push(
      there.has('dial_in')
        ? 'Ask the organiser for an invitation with a phone number: it can call that.'
        : 'Ask the organiser for an invitation with a phone number, and give this receptionist a phone line that may call it.',
    );
  else if (callsOff) helps.push("Allow it to call a meeting's phone number: Settings, Ways into meetings.");
  else if (!there.has('dial_in'))
    helps.push('The invitation has a phone number: with a phone line of its own it could call that.');
  else helps.push('It may not call numbers of that country: meetings.dial_in.allowed_countries in the settings.');
  if (hasLink) helps.push('Set up a way to join by the link: Settings, Ways into meetings, says what each needs.');
  helps.push(START_HERE);
  return { way: null, hears: false, speaks: false, names: false, atDoor: false, says: NONE, passed, helps };
}

/** Why an invitation is not joined that a way in would mend. */
const FOR_WANT_OF_A_WAY: readonly (string | null)[] = ['no_way_in', 'number_not_allowed', 'dial_in_off'];

/** Whether there is something to say about the way into this meeting: it is ahead, on, or left out for want of one. */
export const hasWayIn = ({ state, reason, endsAt }: StoredMeeting, now: number): boolean =>
  state === 'held' ||
  state === 'scheduled' ||
  state === 'joining' ||
  state === 'in_meeting' ||
  (state === 'skipped' && FOR_WANT_OF_A_WAY.includes(reason) && Date.parse(endsAt) > now);

export const wayInOf = (facts: WayInFacts): WayIn =>
  (facts.meeting.state === 'joining' || facts.meeting.state === 'in_meeting' ? wayNow(facts) : undefined) ??
  wayPlanned(facts);
