// The `phone_agent.plivo` descriptor (PANT-3647): the second `phone_agent` adapter, beside Retell. It is chosen like
// any other adapter, with `cardea settings adapter <slug> phone_agent phone_agent.plivo` (approval-required, D41),
// and published with `cardea phone-agent publish <slug>`. Its two routes are the same as Retell's; what they do with a
// request is the core's (src/phone-agent/service.ts), handed in by the composition root as `wire`.
//
// Plivo signs nothing its agent sends, so each receptionist gets a key of its own, made here the first time the
// adapter is built and kept in that receptionist's secrets. Nobody types it and nothing shows it.
import { randomBytes } from 'node:crypto';
import { type AdapterDescriptor, type AdapterGuide, Secret, type WizardStep } from '@cardea/conversation';
import { PHONE_AGENT_CAPABILITY, type PhoneAgentInstance } from '../../../contracts/phone-agent.js';
import { basic, probeKey } from '../../guide-probe.js';
import { type PhoneAgentWire, RETELL_ROUTES } from '../retell/descriptor.js';
import { createPlivoAgentAdapter } from './client.js';
import {
  PLIVO_ACTIONS_KEY,
  PLIVO_AGENT_ID,
  PLIVO_AGENT_PRICE,
  PLIVO_AGENT_SETUP,
  PLIVO_AUTH_ID,
  PLIVO_AUTH_TOKEN,
  PLIVO_DEFAULT_BASE_URL,
  PlivoAgentSettingsSchema,
} from './settings.js';

/** The same two routes as every `phone_agent` adapter: `ask` and `ended`, raw body. */
export const PLIVO_AGENT_ROUTES = RETELL_ROUTES;

export interface PlivoAgentOptions {
  /** Test seam. Production leaves it unset. */
  fetchImpl?: typeof fetch;
}

const REGION =
  "Plivo's Agents API works only for a main account in Plivo's US region with AI agents turned on. A subaccount, or an account in the India region, cannot use it.";

export const plivoAgentGuide: AdapterGuide = {
  provider: 'Plivo',
  cost: `Plivo charges for each minute of call: by its price list about ${PLIVO_AGENT_PRICE.centsPerMinute} US cents a minute for a call to a US number, plus the number you have there. Billed by Plivo, not Cardea.`,
  steps: [
    { text: 'Sign in to your Plivo account (a main account in the US region)', url: 'https://console.plivo.com/' },
    { text: 'Have a number there already: Cardea never buys one for this way of answering' },
    {
      text: 'The Auth ID and the Auth Token are at the top of the console’s home page. Copy each one into its box',
      url: 'https://console.plivo.com/dashboard/',
    },
  ],
  values: [
    {
      field: PLIVO_AUTH_ID,
      where: 'Auth ID on the console home page.',
      looksLike: 'About 20 capital letters and digits, starting MA.',
    },
    {
      field: PLIVO_AUTH_TOKEN,
      where: 'Auth Token beside it (press the eye to show it).',
      looksLike: 'About 40 letters and digits.',
    },
  ],
  checkFields: [PLIVO_AUTH_ID, PLIVO_AUTH_TOKEN],
  async check(values, fetch) {
    const id = values[PLIVO_AUTH_ID] ?? '';
    let refusedForRegion = false;
    const result = await probeKey(
      {
        provider: 'Plivo',
        url: `${PLIVO_DEFAULT_BASE_URL}/v1/Account/${encodeURIComponent(id)}/AgentFlow/?limit=1`,
        headers: { authorization: basic(id, values[PLIVO_AUTH_TOKEN] ?? '') },
        redo: 3,
      },
      async (url, init) => {
        const response = await fetch(url, init);
        refusedForRegion = response.status === 403;
        return response;
      },
    );
    // 401 is a wrong value; 403 is an account the Agents API is not open to.
    return refusedForRegion
      ? { ok: false, reason: `Plivo accepted no agents for this account (it answered 403). ${REGION}`, redo: 1 }
      : result;
  },
};

const STEP: WizardStep = {
  id: 'service',
  title: 'A phone agent run by Plivo',
  help: PLIVO_AGENT_SETUP,
  fields: [
    { name: PLIVO_AUTH_ID, label: 'Plivo Auth ID', kind: 'secret', required: true },
    { name: PLIVO_AUTH_TOKEN, label: 'Plivo Auth Token', kind: 'secret', required: true },
  ],
};

export function plivoAgentDescriptor(
  wire?: PhoneAgentWire,
  opts: PlivoAgentOptions = {},
): AdapterDescriptor<typeof PHONE_AGENT_CAPABILITY> {
  return {
    descriptorVersion: 1,
    id: PLIVO_AGENT_ID,
    capability: PHONE_AGENT_CAPABILITY,
    title: 'Phone agent run by Plivo',
    summary:
      'Plivo answers a number you have there with its own voice agent; Cardea writes its instructions from public facts, answers its questions and keeps the call.',
    firstParty: false,
    routes: PLIVO_AGENT_ROUTES,
    settingsVersion: 1,
    settingsSchema: PlivoAgentSettingsSchema,
    secrets: [
      {
        name: PLIVO_AUTH_ID,
        purpose: 'Signs in to Plivo to publish and remove the agent and to read its calls.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: PLIVO_AUTH_TOKEN,
        purpose: 'Signs in to Plivo with the Auth ID.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: PLIVO_ACTIONS_KEY,
        purpose: "Made by Cardea: the agent sends it with each request, so Cardea knows the request is its agent's.",
        required: false,
        receptionistOnly: true,
      },
    ],
    guide: plivoAgentGuide,
    wizardSteps: [STEP],
    async doctor(ctx) {
      const both = (await ctx.hasSecret(PLIVO_AUTH_ID)) && (await ctx.hasSecret(PLIVO_AUTH_TOKEN));
      return [
        both
          ? { level: 'ok', message: `${PLIVO_AGENT_ID}: the Auth ID and Auth Token are set` }
          : {
              level: 'note',
              message: `${PLIVO_AGENT_ID}: the Auth ID and Auth Token are not both set; they are asked for when the adapter is chosen.`,
            },
        { level: 'note', message: `${PLIVO_AGENT_ID}: ${REGION}` },
        {
          level: 'note',
          message: `${PLIVO_AGENT_ID}: Cardea's safety monitor cannot step in on calls a phone agent answers.`,
        },
      ];
    },
    async create(scope, settings): Promise<PhoneAgentInstance> {
      const parsed = PlivoAgentSettingsSchema.parse(settings ?? {});
      const authId = await scope.secrets.get(PLIVO_AUTH_ID);
      const authToken = await scope.secrets.get(PLIVO_AUTH_TOKEN);
      let actionsKey = await scope.secrets.get(PLIVO_ACTIONS_KEY);
      if (actionsKey === undefined) {
        const made = Secret.of(randomBytes(32).toString('hex'));
        // A key that could not be kept is not used: the next start would make another, and the agent's requests
        // would be refused. Without one, publish says the key is missing.
        actionsKey = await scope.secrets.set(PLIVO_ACTIONS_KEY, made).then(
          () => made,
          () => undefined,
        );
      }
      const adapter = createPlivoAgentAdapter({
        baseUrl: parsed.base_url,
        authId,
        authToken,
        actionsKey,
        fetchImpl: opts.fetchImpl,
      });
      const wired = wire === undefined ? undefined : await wire(scope, adapter);
      return {
        ...adapter,
        options: {
          maxCallSeconds: parsed.max_call_minutes * 60,
          retentionDays: parsed.retention_days,
          ...(parsed.number === undefined ? {} : { number: parsed.number }),
        },
        price: PLIVO_AGENT_PRICE,
        setup: () => PLIVO_AGENT_SETUP,
        ...(wired === undefined ? {} : { routeHandlers: { http: wired.handlers } }),
        ...(wired?.dispose === undefined ? {} : { dispose: wired.dispose }),
      };
    },
  };
}
