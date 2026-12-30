// The phone channel as a meeting joiner, over the fake carrier (j3-dial-in-join tests): one fake clock
// for the channel, the speech runtime, the conversation host and the meeting runner, the real host over
// a scripted model, and a store that keeps what it is given. Placeholder names, invented meeting ids and
// the reserved numbers only. No network.
import { type LlmAdapter, Secret, type TurnDecision } from '@cardea/conversation';
import { createPhoneTwilioChannel, type PhoneTwilioChannel } from '../../src/adapters/channel/phone-twilio/adapter.js';
import type { PhoneCallReports } from '../../src/adapters/channel/phone-twilio/handlers.js';
import type { MeetingDialConfig } from '../../src/adapters/channel/phone-twilio/meeting.js';
import { type CallOwners, createCallOwners } from '../../src/adapters/channel/phone-twilio/owners.js';
import {
  type PhoneTwilioSettings,
  PhoneTwilioSettingsSchema,
} from '../../src/adapters/channel/phone-twilio/settings.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type { ConversationHost, JoinResult, MeetingJoinTarget, OutcomeSink } from '../../src/contracts/index.js';
import { meetingLimits } from '../../src/core/meetings-live.js';
import { createEventBus } from '../../src/events/bus.js';
import type { MeetingStateEvent } from '../../src/events/types.js';
import { createMeetingRunner, type MeetingLogEntry, type MeetingRun } from '../../src/meetings/runner.js';
import { createMemoryMeetingStore } from '../../src/meetings/store-port.js';
import { phoneWiring } from '../../src/phone/wiring.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { ScreeningSetup } from '../../src/screening/index.js';
import { meetingClock } from '../meetings/rig.js';
import { baseConfig } from '../screening/fixtures.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../support/fake-carrier.js';
import { BRIDGE_NUMBER, fakeMeetingCarrier, OWN_NUMBER } from '../support/fake-meeting-dial.js';
import { settle } from '../support/fake-relay.js';
import { type FakeTwilioOptions, SENTINEL_SID, SENTINEL_TOKEN } from '../support/fake-twilio-http.js';

export const MEETING_ID = 'meeting-0000-0001';
/** A meeting id, a pause of two commas and a passcode. */
export const DIGITS = '0000000000#,,4815162342#';
const DIAL_IN = { platform: 'zoom' as const, dialIn: { e164: BRIDGE_NUMBER, digits: DIGITS } };
export const TARGET: MeetingJoinTarget = { ...DIAL_IN, displayName: 'Example Desk (AI assistant)' };
export const MAX_MINUTES = 45;
export const ADMIT_WAIT_SECONDS = 300;
export const SETTLE_SECONDS = 8;

export type OutcomeEntry = Parameters<OutcomeSink['record']>[0];

export interface DialRigOptions {
  llm?: LlmAdapter;
  decisions?: readonly TurnDecision[];
  settings?: Partial<PhoneTwilioSettings>;
  /** Changes to what the joins need; `account: null` is a receptionist without a stored carrier account. */
  meetings?: Partial<Omit<MeetingDialConfig, 'account'>> & { account?: null };
  twilio?: FakeTwilioOptions;
  /** The runner's own limits, where a test needs others. */
  maxMinutes?: number;
}

/** One running channel instance of the receptionist. */
export interface DialInstance {
  channel: PhoneTwilioChannel;
  /** Ends every call and stops the channel. */
  stop(): Promise<void>;
  /** Lets go of the channel as a settings change does: it takes nothing new and ends with its last call. */
  release(): Promise<void>;
}

export function dialRig(opts: DialRigOptions = {}) {
  const clock = meetingClock();
  const config: ScreeningSetup = baseConfig();
  const maxMinutes = opts.maxMinutes ?? MAX_MINUTES;
  // As the service gives them to a receptionist that may be in by phone.
  const limits = meetingLimits(maxMinutes, true);
  const outcomes: OutcomeEntry[] = [];
  const warnings: { fields: Record<string, unknown>; msg: string }[] = [];
  const reported: { what: string; detail: unknown }[] = [];
  const owners: CallOwners = createCallOwners();
  const llm = opts.llm ?? scriptedLlm(opts.decisions ?? []);
  let nextId = 0;

  const safety = createSafetyFactories({
    limits,
    clock,
    secrets: () => [TEST_AUTH_TOKEN, SENTINEL_TOKEN, SENTINEL_SID],
    internalNames: () => [],
  });
  const host: ConversationHost = createConversationHost({
    loadConfig: async () => config,
    llm: async () => llm,
    clock,
    newId: () => `meeting-conv-${String(++nextId).padStart(4, '0')}`,
    outcomeSink: {
      async record(entry) {
        outcomes.push(entry);
      },
    },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits,
  });

  // The carrier posts to the instance built last, as the public mount does.
  let current: PhoneTwilioChannel;
  const carrier: FakeCarrier = new FakeCarrier({
    handlers: {
      get http() {
        return current.routeHandlers.http ?? {};
      },
      get ws() {
        return current.routeHandlers.ws ?? {};
      },
    },
  });
  const twilio = fakeMeetingCarrier(() => carrier, opts.twilio);
  const reports: PhoneCallReports = {
    forwardAttempted: (...detail) => void reported.push({ what: 'forward_attempted', detail }),
    forwardResult: (...detail) => void reported.push({ what: 'forward_result', detail }),
    runtime: (...detail) => void reported.push({ what: 'runtime', detail }),
  };

  const meetings: MeetingDialConfig | undefined =
    opts.meetings?.account === null
      ? undefined
      : {
          routeId: async () => TEST_ROUTE_ID,
          allowedCountries: ['US'],
          maxMinutes,
          admitWaitSeconds: ADMIT_WAIT_SECONDS,
          settleSeconds: SETTLE_SECONDS,
          ...opts.meetings,
          account: {
            credentials: async () => ({
              accountSid: Secret.of(SENTINEL_SID),
              authToken: Secret.of(SENTINEL_TOKEN),
            }),
            httpClient: twilio.http,
          },
        };

  /** Builds a channel as a settings change does: the new one takes the carrier's requests from now on. */
  const build = (settings: Partial<PhoneTwilioSettings> = opts.settings ?? {}): DialInstance => {
    const runtime = createCarrierSpeechRuntime({ clock, timers: clock });
    const channel = createPhoneTwilioChannel({
      settings: PhoneTwilioSettingsSchema.parse({ numberE164: OWN_NUMBER, ...settings }),
      authToken: async () => TEST_AUTH_TOKEN,
      ...phoneWiring({
        settings: {
          publicBaseUrl: async () => TEST_PUBLIC_URL,
          contactSalt: async () => 'meeting-test-salt',
          screening: async () => config,
        },
        runtime,
        clock,
        timers: clock,
        log: { warn: (fields, msg) => void warnings.push({ fields, msg }) },
      }),
      ...(meetings === undefined ? {} : { meetings }),
      owners,
      reports,
    });
    const abort = new AbortController();
    const running = channel.run(host, abort.signal);
    current = channel;
    return {
      channel,
      async stop() {
        await channel.stop();
        abort.abort();
        await running;
        await runtime.dispose();
      },
      async release() {
        abort.abort();
        await Promise.all([running, runtime.dispose()]);
      },
    };
  };
  const first = build();

  const store = createMemoryMeetingStore();
  const bus = createEventBus({ clock });
  const events: MeetingStateEvent[] = [];
  bus.subscribeMeetings({ scopeId: 'front-desk' }, (event) => void events.push(event));
  const logs: MeetingLogEntry[] = [];
  const runner = createMeetingRunner({
    scopeId: 'front-desk',
    receptionistName: 'Example Desk',
    answersFor: 'Example Studio',
    salt: 'meeting-test-salt',
    joiners: [{ id: 'channel.phone-twilio', joiner: first.channel }],
    clock,
    store,
    host,
    events: bus,
    admitWaitSeconds: ADMIT_WAIT_SECONDS,
    log: (entry) => void logs.push(entry),
  });

  /** Moves the clock and lets what that started run. */
  const elapse = async (ms: number): Promise<void> => {
    clock.elapse(ms);
    await settle(10);
  };

  /** One `join` called directly, with what it settled with and how often it reported waiting. */
  const join = (target: MeetingJoinTarget = TARGET, abort = new AbortController()) => {
    const state: { result?: JoinResult; settled: number; waiting: number } = { settled: 0, waiting: 0 };
    const done = first.channel
      .join({
        meetingId: MEETING_ID,
        target,
        signal: abort.signal,
        onWaiting: () => {
          state.waiting += 1;
        },
      })
      .then((result) => {
        state.result = result;
        state.settled += 1;
        return result;
      });
    return { state, done, abort };
  };

  /** Starts a meeting through the runner and takes it to where the receptionist has announced itself. */
  const meet = async (): Promise<MeetingRun> => {
    const run = runner.start({ meetingId: MEETING_ID, source: { eventUid: 'event-0001' }, target: DIAL_IN });
    await settle(10);
    await twilio.last().pickUp();
    await elapse(SETTLE_SECONDS * 1000 + 500);
    return run;
  };

  return {
    ...first,
    clock,
    config,
    llm,
    carrier,
    twilio,
    host,
    outcomes,
    warnings,
    reported,
    events,
    logs,
    store,
    runner,
    build,
    elapse,
    join,
    meet,
    /** Everything written down or reported anywhere, for a check that something is in none of it. */
    traces: () => JSON.stringify([outcomes, warnings, reported, events, logs]),
  };
}

export type DialRig = ReturnType<typeof dialRig>;

/** Lets queued work run. */
export { settle };
