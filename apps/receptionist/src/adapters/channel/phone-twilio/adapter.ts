// `channel.phone-twilio` (s1-phone-twilio, D35): the live channel for a phone number on Twilio. The
// carrier does the speech; Cardea answers its webhooks, runs each call through the conversation host
// and the carrier-speech runtime, and forwards with a cold dial or takes a message.
//
// The carrier pulls every step of an answered call from a webhook, so the channel calls nobody's API
// for one: a forward is the TwiML returned to the `action` webhook. The one call it places itself is to
// a meeting's dial-in number (meeting.ts, j3-dial-in-join), when the meeting runner asks it to join. `forward()` is that same step for a caller
// in core: it marks the session's call as dialling and resolves when the operator accepted (`yes`)
// or the dial failed (`no`).
import type {
  ConversationHost,
  LiveChannelAdapter,
  MeetingJoiner,
  RoutedAdapterInstance,
} from '../../../contracts/index.js';
import { createPhoneCalls, type PhoneCallDeps } from './handlers.js';

export const PHONE_TWILIO_ID = 'channel.phone-twilio';

export type PhoneTwilioDeps = Omit<PhoneCallDeps, 'host'>;

export interface PhoneTwilioChannel extends LiveChannelAdapter, RoutedAdapterInstance, MeetingJoiner {
  forwardNow: NonNullable<LiveChannelAdapter['forwardNow']>;
  /** Calls this receptionist has in progress, calls to meetings included. */
  activeCalls(): number;
  /** Refuses new calls from now on, without waiting; the calls in progress go on (a removal's drain). */
  refuse(): void;
  /** Ends every call now, for a listener that is going away. `dispose` waits for them instead. */
  stop(): Promise<void>;
}

export function createPhoneTwilioChannel(deps: PhoneTwilioDeps): PhoneTwilioChannel {
  let host: ConversationHost | undefined;
  const calls = createPhoneCalls({ ...deps, host: () => host });

  return {
    traits: Object.freeze({ kind: 'live', features: Object.freeze(['audio', 'dtmf', 'can_join_meeting'] as const) }),
    routeHandlers: calls.routeHandlers,
    forward: calls.forward,
    abilities: calls.meetings.abilities,
    ...(calls.meetings.recorder === undefined ? {} : { recorder: calls.meetings.recorder }),
    canJoin: calls.meetings.canJoin,
    join: calls.meetings.join,
    leave: calls.meetings.leave,
    forwardNow: calls.forwardNow,
    activeCalls: calls.activeCalls,
    refuse: calls.refuse,
    stop: calls.stop,

    /** Takes calls for `host` until `signal` aborts, then lets the calls in progress end. */
    async run(given, signal) {
      if (host !== undefined) throw new Error(`${PHONE_TWILIO_ID} is already running`);
      host = given;
      if (!signal.aborted) {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      await calls.drain();
    },

    /** The drain rule: no new call is taken, and this resolves only when every call in progress has ended. */
    dispose: () => calls.drain(),
  };
}
