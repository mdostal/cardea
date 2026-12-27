// Shared setup for the phone channel tests (s1-phone-twilio): one channel with a fake clock, the
// carrier-speech runtime, a fake carrier, and either the real conversation host over a scripted
// model or the stub host. Test-only. No network.
import { type ConversationLimits, firstNumberLimits, type LlmAdapter, type TurnDecision } from '@cardea/conversation';
import {
  createPhoneTwilioChannel,
  type PhoneTwilioChannel,
  type PhoneTwilioDeps,
} from '../../../src/adapters/channel/phone-twilio/adapter.js';
import {
  type PhoneTwilioSettings,
  PhoneTwilioSettingsSchema,
} from '../../../src/adapters/channel/phone-twilio/settings.js';
import {
  type CarrierSpeechRuntime,
  createCarrierSpeechRuntime,
} from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createConversationHost } from '../../../src/channels/host.js';
import { loadConvoScript, scriptedLlm } from '../../../src/channels/scripted.js';
import type { ConversationHost, OutcomeSink } from '../../../src/contracts/index.js';
import { phoneWiring } from '../../../src/phone/wiring.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import type { ScreeningSetup } from '../../../src/screening/index.js';
import { baseConfig } from '../../screening/fixtures.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { conversationFixture, fakeClock } from '../../support/scripted-conversation.js';

export const TEST_SALT = 'phone-test-salt';

export type OutcomeEntry = Parameters<OutcomeSink['record']>[0];

export interface Warning {
  fields: Record<string, unknown>;
  msg: string;
}

export interface PhoneRigOptions {
  /** The host the channel runs on; default: the real host over `llm`. */
  host?: ConversationHost;
  /** The model of the real host. */
  llm?: LlmAdapter;
  settings?: Partial<PhoneTwilioSettings>;
  config?: ScreeningSetup;
  /** The setup as the settings hold it now, read on every call; default: `config`. */
  screening?: () => ScreeningSetup;
  limits?: ConversationLimits;
  /** Put around the engine's conversations, as the takeover is in the service. */
  wrapEngine?: (host: ConversationHost) => ConversationHost;
  /** What the channel reads as its token; default the fake carrier's. */
  authToken?: () => Promise<string | undefined>;
  publicBaseUrl?: string | undefined;
  /** Records the operator's forwarding test call coming back (s11-one-phone); answers whether it was one. */
  forwardTestArrived?: (call: { from: string | undefined; forwardedFrom?: string | undefined }) => Promise<boolean>;
  /** The install desk's answer for a new call (S13.20); absent, single-owner mode. */
  deskAnswer?: PhoneTwilioDeps['deskAnswer'];
  /** The inside assistant on forwarded calls (s18-phone-sit-in); absent, none. */
  companion?: PhoneTwilioDeps['companion'];
  /** A new call answered busy, kept as missed (PANT-3654); absent, nothing is kept. */
  missed?: PhoneTwilioDeps['missed'];
}

export interface PhoneRig {
  channel: PhoneTwilioChannel;
  carrier: FakeCarrier;
  runtime: CarrierSpeechRuntime;
  time: ReturnType<typeof fakeClock>;
  config: ScreeningSetup;
  /** Every outcome the real host recorded, in order. */
  outcomes: OutcomeEntry[];
  warnings: Warning[];
  /** Ends every call that is still up and stops the channel. */
  stop(): Promise<void>;
}

/** The scripted decisions of a conversation fixture. */
export async function fixtureDecisions(name: string): Promise<TurnDecision[]> {
  return (await loadConvoScript(conversationFixture(name))).model;
}

export function phoneRig(opts: PhoneRigOptions = {}): PhoneRig {
  const time = fakeClock();
  const config = opts.config ?? baseConfig();
  const limits = opts.limits ?? firstNumberLimits;
  const outcomes: OutcomeEntry[] = [];
  const warnings: Warning[] = [];
  const runtime = createCarrierSpeechRuntime({ clock: time.clock, timers: time.timers });
  let nextId = 0;

  const safety = createSafetyFactories({
    limits,
    clock: time.clock,
    secrets: () => [TEST_AUTH_TOKEN],
    internalNames: () => [],
  });
  const host =
    opts.host ??
    createConversationHost({
      loadConfig: async () => config,
      llm: async () => opts.llm ?? scriptedLlm([]),
      clock: time.clock,
      newId: () => `phone-${String(++nextId).padStart(4, '0')}`,
      outcomeSink: {
        async record(entry) {
          outcomes.push(entry);
        },
      },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits,
      ...(opts.wrapEngine ? { wrapEngine: opts.wrapEngine } : {}),
    });

  const channel = createPhoneTwilioChannel({
    settings: PhoneTwilioSettingsSchema.parse(opts.settings ?? {}),
    authToken: opts.authToken ?? (async () => TEST_AUTH_TOKEN),
    ...(opts.forwardTestArrived ? { forwardTestArrived: opts.forwardTestArrived } : {}),
    ...(opts.deskAnswer ? { deskAnswer: opts.deskAnswer } : {}),
    ...(opts.companion ? { companion: opts.companion } : {}),
    ...(opts.missed ? { missed: opts.missed } : {}),
    ...phoneWiring({
      settings: {
        publicBaseUrl: async () => ('publicBaseUrl' in opts ? opts.publicBaseUrl : TEST_PUBLIC_URL),
        contactSalt: async () => TEST_SALT,
        screening: async () => opts.screening?.() ?? config,
      },
      runtime,
      clock: time.clock,
      timers: time.timers,
      log: { warn: (fields, msg) => warnings.push({ fields, msg }) },
    }),
  });
  const abort = new AbortController();
  const running = channel.run(host, abort.signal);
  const carrier = new FakeCarrier({ handlers: channel.routeHandlers });

  return {
    channel,
    carrier,
    runtime,
    time,
    config,
    outcomes,
    warnings,
    async stop() {
      await channel.stop();
      abort.abort();
      await running;
    },
  };
}
