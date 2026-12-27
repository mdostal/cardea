// The `phone_agent.retell` descriptor (s28-phone-agent, proposed D139). It is chosen like any other adapter, with
// `cardea settings adapter <slug> phone_agent phone_agent.retell` (approval-required, D41), and published with
// `cardea phone-agent publish <slug>`. Its two routes, `ask` and `ended`, take the raw body so the signature can be
// checked over the exact bytes, and sit under the receptionist's own opaque route id on the public listener.
//
// What the routes do with a request is the core's (src/phone-agent/service.ts), handed in by the composition root
// as `wire`. The static adapter list holds the descriptor without it: the adapter can still check its key, list
// voices and numbers, publish and remove (from the terminal), but answers nothing on the public listener.
import type { AdapterDescriptor, AdapterGuide, RouteTemplate, Scope, WizardStep } from '@cardea/conversation';
import {
  PHONE_AGENT_ASK_ROUTE,
  PHONE_AGENT_CAPABILITY,
  PHONE_AGENT_ENDED_ROUTE,
  type PhoneAgentAdapter,
  type PhoneAgentFacts,
  type PhoneAgentInstance,
} from '../../../contracts/phone-agent.js';
import type { PublicHttpHandler } from '../../../contracts/public-routes.js';
import { probeKey } from '../../guide-probe.js';
import { createRetellAdapter } from './client.js';
import {
  RETELL_API_KEY,
  RETELL_DEFAULT_BASE_URL,
  RETELL_FACTS,
  RETELL_ID,
  RETELL_PRICE,
  RETELL_SETUP,
  RETELL_SIGN_UP_URL,
  RetellSettingsSchema,
} from './settings.js';

export const RETELL_ROUTES: readonly RouteTemplate[] = Object.freeze([
  { kind: 'http', method: 'POST', pathSuffix: PHONE_AGENT_ASK_ROUTE, rawBody: true },
  { kind: 'http', method: 'POST', pathSuffix: PHONE_AGENT_ENDED_ROUTE, rawBody: true },
] as const);

/**
 * Builds the `ask` and `ended` handlers for one receptionist's adapter, in the running service, and what lets go of
 * what they hold when the instance is replaced.
 */
export type PhoneAgentWire = (
  scope: Scope,
  adapter: PhoneAgentAdapter,
) => Promise<{ readonly handlers: Readonly<Record<string, PublicHttpHandler>>; dispose?(): Promise<void> }>;

export interface RetellOptions {
  /** Test seam. Production leaves it unset. */
  fetchImpl?: typeof fetch;
}

export const retellGuide: AdapterGuide = {
  provider: 'Retell AI',
  cost: `Retell AI charges for each minute of call; by its own example about ${RETELL_PRICE.centsPerMinute} US cents a minute, plus the number you have there. Billed by Retell AI, not Cardea; max_call_minutes limits one call.`,
  steps: [
    { text: 'Sign in to your Retell AI account, or make one', url: RETELL_SIGN_UP_URL },
    { text: 'Buy or import a number there if you have none: Cardea never buys one' },
    { text: 'Open API Keys, and copy the key that has the webhook badge: Cardea checks every request with it' },
    { text: 'Paste the key in the box below. Cardea keeps it in this receptionist’s secrets and never shows it again' },
  ],
  values: [{ field: RETELL_API_KEY, where: 'the API key with the webhook badge.', looksLike: 'Starts with key_.' }],
  checkFields: [RETELL_API_KEY],
  check: (values, send) =>
    probeKey(
      {
        provider: 'Retell AI',
        url: `${RETELL_DEFAULT_BASE_URL}/list-voices`,
        headers: { authorization: `Bearer ${values[RETELL_API_KEY] ?? ''}` },
        redo: 3,
      },
      send,
    ),
};

const STEP: WizardStep = {
  id: 'service',
  title: 'A phone agent run by Retell AI',
  help: RETELL_SETUP,
  fields: [{ name: RETELL_API_KEY, label: 'Retell AI API key', kind: 'secret', required: true }],
};

export function retellDescriptor(
  wire?: PhoneAgentWire,
  opts: RetellOptions = {},
): AdapterDescriptor<typeof PHONE_AGENT_CAPABILITY> & { readonly phoneAgentFacts: PhoneAgentFacts } {
  return {
    descriptorVersion: 1,
    phoneAgentFacts: RETELL_FACTS,
    id: RETELL_ID,
    capability: PHONE_AGENT_CAPABILITY,
    title: 'Phone agent run by Retell AI',
    summary:
      'Retell AI answers a number you have there with its own voice agent; Cardea writes its instructions from public facts, answers its questions and keeps the call.',
    firstParty: false,
    routes: RETELL_ROUTES,
    settingsVersion: 1,
    settingsSchema: RetellSettingsSchema,
    secrets: [
      {
        name: RETELL_API_KEY,
        purpose: 'Publishes and removes the agent, and checks that each request really comes from Retell AI.',
        required: true,
        receptionistOnly: true,
      },
    ],
    guide: retellGuide,
    wizardSteps: [STEP],
    async doctor(ctx) {
      return [
        (await ctx.hasSecret(RETELL_API_KEY))
          ? { level: 'ok', message: `${RETELL_ID}: the key is set` }
          : { level: 'note', message: `${RETELL_ID}: no key is set; it is asked for when the adapter is chosen.` },
        {
          level: 'note',
          message: `${RETELL_ID}: Cardea's safety monitor cannot step in on calls a phone agent answers.`,
        },
      ];
    },
    async create(scope, settings): Promise<PhoneAgentInstance> {
      const parsed = RetellSettingsSchema.parse(settings ?? {});
      const apiKey = await scope.secrets.get(RETELL_API_KEY);
      const adapter = createRetellAdapter({ baseUrl: parsed.base_url, apiKey, fetchImpl: opts.fetchImpl });
      const wired = wire === undefined ? undefined : await wire(scope, adapter);
      return {
        ...adapter,
        options: {
          maxCallSeconds: parsed.max_call_minutes * 60,
          retentionDays: parsed.retention_days,
          ...(parsed.voice_id === undefined ? {} : { voiceId: parsed.voice_id }),
          ...(parsed.number === undefined ? {} : { number: parsed.number }),
        },
        price: RETELL_PRICE,
        setup: () => RETELL_SETUP,
        ...(wired === undefined ? {} : { routeHandlers: { http: wired.handlers } }),
        ...(wired?.dispose === undefined ? {} : { dispose: wired.dispose }),
      };
    },
  };
}
