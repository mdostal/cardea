// The `channel.phone-twilio` descriptor (s1-phone-twilio, D16 to D19, D45): strict settings, one
// receptionist-only secret, the route templates, one wizard step and an offline doctor.
//
// The secret. A scope's secrets are namespaced by adapter, so this channel cannot read the token
// `numbers.twilio` holds. It declares its own `AUTH_TOKEN`, used only to check the carrier's
// signatures; the wizard copies the token already entered for the number after a yes
// (`same_account_as_number`), so the operator is not asked for it twice.
//
// The id. The plan names this adapter `channel.phone.twilio`; adapter ids hold one dot (the grammar
// scoped secrets and scope directories check), so the id is `channel.phone-twilio`, in the form the
// foundation's paper adapter used.
//
// What a running channel needs besides its settings and that secret (the public address, the
// receptionist's contact salt, its screening settings, the carrier-speech runtime and the
// conversation host) is handed in as `PhoneTwilioWiring` by whoever builds the descriptor. The
// composition root does, over the receptionist's stored settings (src/phone/stored.ts). The static
// adapter list holds the descriptor without wiring: it describes the adapter (routes, settings,
// wizard step, doctor) and its `create` fails naming why.
import type { AdapterDescriptor, DoctorFinding, RouteTemplate, Scope, WizardStep } from '@cardea/conversation';
import type { ConversationHost } from '../../../contracts/index.js';
import { createPhoneTwilioChannel, PHONE_TWILIO_ID, type PhoneTwilioChannel, type PhoneTwilioDeps } from './adapter.js';
import { PHONE_ROUTES } from './handlers.js';
import { MEETING_ROUTES } from './meeting.js';
import { PhoneTwilioSettingsSchema } from './settings.js';

export const PHONE_TWILIO_SECRET = 'AUTH_TOKEN';

/** The wizard answer that says the number's carrier account also signs the call webhooks. */
export const SAME_ACCOUNT_FIELD = 'same_account_as_number';

/** The routes: seven signed form posts, read as raw bytes, and the relay socket. */
export const PHONE_TWILIO_ROUTES: readonly RouteTemplate[] = Object.freeze([
  { kind: 'http', method: 'POST', pathSuffix: PHONE_ROUTES.voice, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: PHONE_ROUTES.action, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: PHONE_ROUTES.whisper, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: PHONE_ROUTES.dialResult, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: PHONE_ROUTES.companion, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: MEETING_ROUTES.voice, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: MEETING_ROUTES.status, rawBody: true },
  { kind: 'ws', method: 'GET', pathSuffix: PHONE_ROUTES.relay },
] as const);

/**
 * Everything a channel needs that is neither its own settings nor its own secret. With `host`, the
 * channel takes calls for it from the moment it is created until it is disposed; `close` then
 * releases what the wiring holds. Without `host` the caller runs the channel itself.
 */
export type PhoneTwilioWiring = Omit<PhoneTwilioDeps, 'settings' | 'authToken'> & {
  host?: ConversationHost;
  close?(): Promise<void>;
  /** Given the channel before it takes a call, so an operator's actions can reach its live calls. */
  opened?(channel: Pick<PhoneTwilioChannel, 'forwardNow' | 'activeCalls' | 'refuse' | 'stop'>): void;
};

const CALLS_STEP: WizardStep = {
  id: 'calls',
  title: 'Phone calls',
  help: [
    'A caller dials your number, the carrier turns their speech into text for Cardea, and Cardea either rings your phone and connects the caller once you press 1, or takes a message.',
    'If you do not answer, are busy or do not press 1, the caller is asked for a message instead; your voicemail never takes the call.',
    'On a trial carrier account the caller first hears the carrier’s trial notice, and Cardea can only ring numbers verified on that account.',
    // What "at once" counts (PANT-2746, f26: personas working alone typed 1 so as not to be rung twice).
    'Even if you work alone, you can keep 3. The receptionist can talk to three callers separately. You still take one call at a time.',
  ].join('\n'),
  fields: [
    {
      name: 'whisperAccept',
      label: 'Ask me to press 1 before a caller is connected',
      kind: 'boolean',
      required: false,
    },
    {
      name: 'maxConcurrentCalls',
      // Filled in with the default (f42: personas typed 3 into an empty box marked "default 3").
      label: 'Calls the receptionist can take at once (extra callers hear busy)',
      kind: 'text',
      required: false,
    },
    {
      name: SAME_ACCOUNT_FIELD,
      // Without "Auth Token" (f13: eleven of thirty simulated personas did not know it).
      label: 'Use the same Twilio account to verify calls as you used for the number',
      kind: 'boolean',
      required: true,
    },
  ],
  check(answers) {
    const calls = answers.maxConcurrentCalls;
    if (typeof calls === 'string' && calls.trim() !== '' && !/^([1-9]|1\d|20)$/.test(calls.trim())) {
      return 'Calls answered at once must be a whole number from 1 to 20, or left empty.';
    }
    return undefined;
  },
};

/**
 * Builds the descriptor. `wire` supplies what a channel needs for one receptionist; without it the
 * descriptor describes the adapter (list, show, doctor, routes) and `create` fails naming why.
 */
export function phoneTwilioDescriptor(
  wire?: (scope: Scope) => PhoneTwilioWiring | Promise<PhoneTwilioWiring>,
): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: PHONE_TWILIO_ID,
    capability: 'channel',
    title: 'Phone (Twilio)',
    summary:
      'Answers calls to a Twilio number, holds the screening conversation, then rings the operator (press 1 to accept) or takes a message.',
    firstParty: false,
    routes: PHONE_TWILIO_ROUTES,
    settingsVersion: 1,
    settingsSchema: PhoneTwilioSettingsSchema,
    secrets: [
      {
        name: PHONE_TWILIO_SECRET,
        purpose: 'Checks that each call webhook and relay connection really comes from the Twilio account.',
        required: true,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [CALLS_STEP],
    async doctor(ctx) {
      const findings: DoctorFinding[] = [];
      if (await ctx.hasSecret(PHONE_TWILIO_SECRET)) {
        findings.push({
          level: 'ok',
          message: 'The token that checks incoming calls is set (not checked online by the doctor).',
        });
      } else {
        findings.push({
          level: 'fail',
          message: `The token that checks incoming calls is not set: ${PHONE_TWILIO_SECRET}. Every call is refused until it is.`,
          fix: `Run the setup wizard's phone calls step for ${ctx.scopeId}, or cardea secrets set ${ctx.scopeId} ${PHONE_TWILIO_SECRET}.`,
        });
      }
      return findings;
    },
    async create(scope, settings): Promise<PhoneTwilioChannel> {
      const parsed = PhoneTwilioSettingsSchema.parse(settings ?? {});
      if (wire === undefined) {
        throw new Error(
          `${PHONE_TWILIO_ID}: phone calls are answered by the running service; start it with cardea start.`,
        );
      }
      const { host, close, opened, ...wiring } = await wire(scope);
      const channel = createPhoneTwilioChannel({
        ...wiring,
        settings: parsed,
        // Read at each check, so a rotated token serves the next request; an unset one refuses every call.
        authToken: async () => (await scope.secrets.get(PHONE_TWILIO_SECRET))?.reveal(),
      });
      opened?.(channel);
      if (host === undefined) return channel;
      // Wired to a host: the instance the resolver hands out is already taking calls.
      const stop = new AbortController();
      const running = channel.run(host, stop.signal);
      return {
        ...channel,
        async dispose() {
          stop.abort();
          try {
            await running;
          } finally {
            await close?.();
          }
        },
      };
    },
  };
}
