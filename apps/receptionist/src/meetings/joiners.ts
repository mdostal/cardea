// Which adapters of this build join meetings for a receptionist, and in which order
// (j3-meetings-store-policy-ops, meetings plan 4.1, 4.6). A joiner is a channel adapter on the list of
// joiner-ids.ts. One that joins by link is an entry of `meetings.joiners`; the dial-in joiner is the
// receptionist's own phone channel, because the call goes out on its number. `meetings.order` says
// which kinds are tried, and in which order; a kind that is left out is not used.
import type { AdapterDescriptor, Registry } from '@cardea/conversation';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type { MeetingJoiner, MeetingPlatform } from '../contracts/meeting.js';
import { type JoinKind, meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { checkJoinerDeclaration, MEETING_JOINER_IDS } from './joiner-ids.js';
import type { Ways } from './policy.js';
import type { OrderedJoiner } from './runner.js';

/** The way in of each joiner adapter. One that is not on MEETING_JOINER_IDS joins nothing in this build. */
export const JOINER_KINDS: Readonly<Record<string, JoinKind>> = Object.freeze({
  'channel.phone-twilio': 'dial_in',
  'channel.phone-plivo': 'dial_in',
  'channel.meet-browser': 'browser',
  'channel.meet-hosted': 'hosted',
});

/** The way in of a joiner adapter, or undefined for any other adapter. Tests pass their own. */
export type JoinerKinds = (adapterId: string) => JoinKind | undefined;

export const buildJoinerKinds: JoinerKinds = (id) =>
  MEETING_JOINER_IDS.includes(id) && Object.hasOwn(JOINER_KINDS, id) ? JOINER_KINDS[id] : undefined;

/**
 * Who hears and who speaks for the receptionist in a meeting, for its usage record (PANT-2889). The
 * joiner hears: the hosted bot service and the meeting bot transcribe, Google Meet in Chrome reads the
 * captions, the dial-in call is the carrier's speech, or on a Plivo line the receptionist's own listener. The
 * hosted bot, Google Meet in Chrome and a Plivo call speak with the receptionist's TTS voice, when it has one; the
 * meeting bot and a Twilio call speak themselves.
 */
export async function meetingSpeech(
  joinerId: string,
  kind: JoinKind | undefined,
  platform: MeetingPlatform,
  voice: () => Promise<string | undefined>,
  listener: () => Promise<string | undefined> = async () => undefined,
): Promise<{ stt: string; tts: string }> {
  const byPlivo = joinerId === 'channel.phone-plivo';
  const ownVoice = byPlivo || kind === 'hosted' || (kind === 'browser' && platform === 'google_meet');
  return {
    stt: (byPlivo ? await listener() : undefined) ?? joinerId,
    tts: (ownVoice ? await voice() : undefined) ?? joinerId,
  };
}

/**
 * True for an adapter that joins meetings by their link and does nothing else: it is added with
 * `meetings.joiners.add` and is never the channel people call.
 */
export function joinsByLinkOnly(adapterId: string): boolean {
  const kind = buildJoinerKinds(adapterId);
  return kind !== undefined && kind !== 'dial_in';
}

type JoinerDocument = Pick<SettingsDocument, 'meetings' | 'adapters'>;

/** One joiner a receptionist can use now. */
export interface JoinerChoice {
  id: string;
  kind: JoinKind;
  settings: Record<string, unknown>;
}

/**
 * Whether the receptionist may call a meeting's phone number (PANT-4256): the operator's choice. Not chosen, a line
 * that joined meetings before there was a choice goes on, and any other does not.
 */
export const dialInAllowed = (document: JoinerDocument): boolean =>
  meetingsOf(document).dial_in.allowed ?? document.adapters.channel?.id === 'channel.phone-twilio';

/** Whether its phone line could call a meeting if it were allowed: what is left to say is how to allow it. */
export const dialInNotAllowed = (document: JoinerDocument, kinds: JoinerKinds): boolean => {
  const phone = document.adapters.channel;
  return (
    !!phone &&
    kinds(phone.id) === 'dial_in' &&
    meetingsOf(document).order.includes('dial_in') &&
    !dialInAllowed(document)
  );
};

/** The receptionist's joiners in the order they are tried. */
export function joinerChoices(document: JoinerDocument, kinds: JoinerKinds): JoinerChoice[] {
  const { joiners, order } = meetingsOf(document);
  const phone = document.adapters.channel;
  return order.flatMap((kind) =>
    (kind === 'dial_in' ? (phone && dialInAllowed(document) ? [phone] : []) : joiners)
      .filter((choice) => kinds(choice.id) === kind)
      .map((choice) => ({ id: choice.id, kind, settings: choice.settings })),
  );
}

/** The ways in the receptionist has a joiner for. */
export function usableWays(document: JoinerDocument, kinds: JoinerKinds): Ways {
  const choices = joinerChoices(document, kinds);
  return {
    link: choices.some((choice) => choice.kind !== 'dial_in'),
    dialIn: choices.some((choice) => choice.kind === 'dial_in'),
    ...(dialInNotAllowed(document, kinds) ? { dialInOff: true } : {}),
  };
}

/** The countries a dial-in number may be in: the setting, or the country of the receptionist's own number. */
export function dialInCountries(document: JoinerDocument): readonly string[] {
  const { allowed_countries } = meetingsOf(document).dial_in;
  if (allowed_countries.length > 0) return allowed_countries;
  const own = document.adapters.channel?.settings.numberE164;
  const country = typeof own === 'string' ? parsePhoneNumberFromString(own)?.country : undefined;
  return country === undefined ? [] : [country];
}

/** The adapter `meetings.joiners.add` may add: a channel of this build that joins by link. */
export function linkJoiner(
  registry: Registry,
  kinds: JoinerKinds,
  adapterId: string,
): AdapterDescriptor<string> | undefined {
  const kind = kinds(adapterId);
  return kind === undefined || kind === 'dial_in' ? undefined : registry.get(adapterId);
}

type Instance = MeetingJoiner & { dispose?(): Promise<void> | void };

export interface OpenedJoiners {
  joiners: OrderedJoiner[];
  /** Lets go of what was created for this run; the phone channel is the service's and stays. */
  close(): Promise<void>;
}

/**
 * Creates the receptionist's joiners for one run, in order. `phone` hands over the running phone
 * channel. One that cannot be created, or whose instance does not join meetings, is reported and left out.
 */
export async function openJoiners(
  choices: readonly JoinerChoice[],
  deps: {
    create(choice: JoinerChoice): Promise<unknown>;
    phone(): Promise<unknown>;
    warn(error: unknown, message: string): void;
  },
): Promise<OpenedJoiners> {
  const joiners: OrderedJoiner[] = [];
  const own: Instance[] = [];
  for (const choice of choices) {
    try {
      const instance = (await (choice.kind === 'dial_in' ? deps.phone() : deps.create(choice))) as Instance;
      if (choice.kind !== 'dial_in') own.push(instance);
      const [problem] = checkJoinerDeclaration(choice.id, instance, [choice.id]);
      if (problem !== undefined) throw new Error(problem);
      joiners.push({
        id: choice.id,
        joiner: instance,
        // The phone channel is built anew at a settings change; one that no longer joins meetings refuses by itself.
        ...(choice.kind === 'dial_in'
          ? {
              async current() {
                const now = (await deps.phone()) as Instance;
                return checkJoinerDeclaration(choice.id, now, [choice.id]).length === 0 ? now : undefined;
              },
            }
          : {}),
      });
    } catch (error) {
      deps.warn(error, 'a meeting joiner could not be opened');
    }
  }
  return {
    joiners,
    async close() {
      for (const instance of own) {
        try {
          await instance.dispose?.();
        } catch (error) {
          deps.warn(error, 'a meeting joiner failed to dispose');
        }
      }
    },
  };
}
