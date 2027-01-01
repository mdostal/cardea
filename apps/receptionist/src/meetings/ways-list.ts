// What the operator reads of the ways into their meetings (PANT-4311, s45-order): for each meeting service its order,
// which ways are set up and what the others would need, and the recommended order where the receptionist still goes by
// the one from before there was one for each service. Fixed words about adapters and settings only.
import type { Registry } from '@cardea/conversation';
import {
  MEETING_SERVICES,
  type MeetingService,
  meetingsOf,
  RECOMMENDED_ORDERS,
  type SettingsDocument,
  type WayKind,
} from '../settings/schema.js';
import { dialInNotAllowed, type JoinerKinds, orderFor, servesPlatform, wayChoices } from './joiners.js';
import { PLATFORM_NAMES } from './platform-names.js';
import type { Objection } from './way-claims.js';

export interface WayRow {
  way: WayKind;
  /** The adapter that would be used, or null. */
  adapter: string | null;
  setUp: boolean;
  /** What is missing, and how to add it; null when it is set up. */
  needs: string | null;
  /** Why it is not used although it is set up; null when it is. */
  passedOver: string | null;
}

export interface ServiceWays {
  service: MeetingService;
  name: string;
  /** `own`: chosen for this service. `general`: it goes by `meetings.order`, as before. */
  order: 'own' | 'general';
  ways: WayRow[];
  recommended: WayKind[];
  /** The recommended order is offered: this service has none of its own yet, and it is another one. */
  offered: boolean;
  /** Whether "Take notes in my meetings" is for its meetings. */
  notes: boolean;
}

export const ONLY_LISTENS_TEXT = 'It only listens, so it is used where the receptionist only takes notes.';

/** The capabilities whose adapters are ways to a meeting's words. */
const WAY_CAPABILITIES = ['channel', 'meeting_transcript'] as const;

export function servicesWays(
  slug: string,
  document: SettingsDocument,
  kinds: JoinerKinds,
  registry: Pick<Registry, 'byCapability'>,
): ServiceWays[] {
  const settings = meetingsOf(document);
  const adapters = WAY_CAPABILITIES.flatMap((capability) => registry.byCapability(capability));

  const needs = (service: MeetingService, way: WayKind): string => {
    if (way === 'dial_in') {
      if (dialInNotAllowed(document, kinds, service))
        return `Your yes to calling a meeting's phone number: cardea settings set ${slug} meetings.dial_in.allowed true`;
      return 'A phone line of its own that can call out.';
    }
    const [can] = adapters.filter(({ id }) => kinds(id) === way && servesPlatform(kinds, id, service));
    return can === undefined
      ? `Nothing in this version of Cardea does that for ${PLATFORM_NAMES[service]} yet.`
      : `${can.title}: cardea meetings joiners add ${slug} ${can.id}`;
  };

  return MEETING_SERVICES.map((service) => {
    const order = orderFor(document, service);
    const choices = wayChoices(document, kinds, service);
    const recommended = [...RECOMMENDED_ORDERS[service]];
    const own = settings.orders[service] !== undefined;
    return {
      service,
      name: PLATFORM_NAMES[service],
      order: own ? 'own' : 'general',
      ways: order.map((way) => {
        const adapter = choices.find(({ kind }) => kind === way)?.id ?? null;
        const setUp = adapter !== null || way === 'this_computer';
        return {
          way,
          adapter,
          setUp,
          needs: setUp ? null : needs(service, way),
          passedOver: way === 'feed' && settings.stance !== 'notes' ? ONLY_LISTENS_TEXT : null,
        };
      }),
      recommended,
      offered: !own && recommended.join() !== order.join(),
      notes: settings.notes_services?.includes(service) ?? service === 'google_meet',
    };
  });
}

/** What came of one way, in the operator's words. */
const CAME: Readonly<Record<string, string>> = {
  joined: 'it was in the meeting this way',
  waiting: 'it waited to be let in',
  dropped: 'the connection dropped',
  not_set_up: 'nothing is set up for it',
  cannot_take: 'it cannot join with the link or number this meeting has',
  only_listens: 'it only listens, and here the receptionist takes part',
  not_admitted: 'somebody did not let it in',
  locked: 'the meeting was locked',
  waited_out: 'nobody let it in in time',
  sign_in_required: 'it is not signed in any more',
  number_not_allowed: 'it may not call this number',
  unreachable: 'the meeting could not be reached',
  bad_target: 'the link or the number does not work',
  provider_error: 'it failed',
  chrome_missing: 'no Google Chrome was found',
  no_display: 'Chrome had no separate display to draw on',
  profile_in_use: "the receptionist's Chrome was open in another window or meeting",
  no_voice: 'the receptionist has no voice set',
  no_line_free: 'the phone account had no call left for it',
  already_there: 'something else of yours was in this meeting',
  kept_out: 'somebody said no to another entry for this meeting',
  not_checked: 'Cardea could not check whether something else of yours was in it',
};
export const cameText = (came: string): string => CAME[came] ?? 'it failed';

/** Why nothing goes in or is fetched any more, for good. */
export const OBJECTION_TEXT: Readonly<Record<Objection, string>> = Object.freeze({
  refused: 'Somebody did not let it in, so nothing else is tried for this meeting and nothing is fetched.',
  removed: 'Somebody removed it, so nothing else is tried for this meeting and nothing is fetched.',
  asked_to_leave: 'Somebody asked it to leave, so nothing else is tried for this meeting and nothing is fetched.',
  stop_recording: 'Somebody asked to stop recording, so nothing else is tried for this meeting and nothing is fetched.',
  notetaker:
    'The note-taker was removed or kept out, so nothing else is tried for this meeting and nothing is fetched.',
  right_withdrawn:
    'The right to read it was withdrawn, so nothing else is tried for this meeting and nothing is fetched.',
});
