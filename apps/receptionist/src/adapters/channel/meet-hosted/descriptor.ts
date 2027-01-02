// The `channel.meet-hosted` descriptor (j3-hosted-bot-join, D33, D45): one setting, two secrets that
// belong to one receptionist, the service's event route, and the checks made before it is added. It is
// added with `meetings.joiners.add`, by a person at the terminal who was told that a third party will
// hear the meeting, and is never chosen as the receptionist's phone channel.
//
// What a joiner needs besides its settings and secrets (the receptionist's voice, its public address,
// the bots it has in other meetings) is handed in by whoever builds the descriptor: the composition
// root, over the stored settings (src/meetings/hosted.ts). The static adapter list holds the
// descriptor without it: it describes the adapter, and its `create` fails naming why.
import type { AdapterDescriptor, RouteTemplate, Scope, Secret, TtsAdapter, WizardStep } from '@cardea/conversation';
import type { LiveChannelAdapter } from '../../../contracts/index.js';
import type { RoutedAdapterInstance } from '../../../contracts/public-routes.js';
import type { CheckedJoiner, JoinerCheck } from '../../../meetings/joiner-check.js';
import { publicRoutePath } from '../../../public/route-grammar.js';
import { checkReachable } from '../../../tunnel/check.js';
import { recallGuide } from '../../provider-guides.js';
import type { HostedBots } from './bots.js';
import { type JoinerClock, realClock } from './clock.js';
import { canSpeak, createMeetHostedJoiner, EVENTS_SUFFIX, type MeetHostedJoiner, ONLY_MEETINGS } from './joiner.js';
import { createBotService } from './service.js';
import { ACKNOWLEDGE, HOSTED_SECRETS, MEET_HOSTED_ID, MeetHostedSettingsSchema, setupText } from './settings.js';
import { isSigningSecret } from './signature.js';

export const MEET_HOSTED_ROUTES: readonly RouteTemplate[] = Object.freeze([
  { kind: 'http', method: 'POST', pathSuffix: EVENTS_SUFFIX, rawBody: true },
] as const);

/** What a joiner needs that is neither its settings nor its secrets. */
export interface MeetHostedWiring {
  /** The voice the receptionist has now, if any. */
  voice: TtsAdapter | undefined;
  /** The address this install is reached at from outside, as stored. */
  publicBaseUrl(): Promise<string | undefined>;
  /** The receptionist's own id on the public listener for this adapter. */
  routeId(): Promise<string | undefined>;
  /** Shared by every joiner of one receptionist, because they share its route. */
  bots: HostedBots;
  maxMinutes: number;
}

export interface MeetHostedOptions {
  /** Test seams. Production leaves them unset. */
  clock?: JoinerClock;
  fetchImpl?: typeof fetch;
}

const CHECK_MS = 10_000;

const STEP: WizardStep = {
  id: 'service',
  title: 'Joining meetings by link through a service',
  help: setupText('us-west-2'),
  fields: [
    { name: HOSTED_SECRETS.apiKey, label: 'Recall.ai API key', kind: 'secret', required: true },
    {
      name: HOSTED_SECRETS.signingSecret,
      label: 'Recall.ai workspace secret (whsec_...)',
      kind: 'secret',
      required: true,
    },
  ],
};

export type MeetHostedChannel = LiveChannelAdapter & MeetHostedJoiner & CheckedJoiner & RoutedAdapterInstance;

const https = (address: string | undefined): address is string =>
  address !== undefined && URL.canParse(address) && new URL(address).protocol === 'https:';

export function meetHostedDescriptor(
  wire?: (scope: Scope) => Promise<MeetHostedWiring>,
  opts: MeetHostedOptions = {},
): AdapterDescriptor<'channel'> {
  const clock = opts.clock ?? realClock;
  const { fetchImpl } = opts;
  return {
    descriptorVersion: 1,
    id: MEET_HOSTED_ID,
    capability: 'channel',
    title: 'Meetings by link (hosted bot)',
    summary:
      'Joins a Zoom, Google Meet, Teams or Webex meeting by its link, through a paid service whose bot hears the meeting.',
    firstParty: false,
    routes: MEET_HOSTED_ROUTES,
    settingsVersion: 1,
    settingsSchema: MeetHostedSettingsSchema,
    secrets: [
      {
        name: HOSTED_SECRETS.apiKey,
        purpose: 'Sends the service’s bot into a meeting and takes it out again.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: HOSTED_SECRETS.signingSecret,
        purpose: 'Checks that what was said in a meeting really comes from the service.',
        required: true,
        receptionistOnly: true,
      },
    ],
    guide: recallGuide,
    wizardSteps: [STEP],
    async doctor(ctx) {
      const held = await Promise.all(Object.values(HOSTED_SECRETS).map((name) => ctx.hasSecret(name)));
      return [
        held.every(Boolean)
          ? { level: 'ok', message: `${MEET_HOSTED_ID}: the key and the signing secret are set` }
          : { level: 'note', message: `${MEET_HOSTED_ID}: no key is set; it is asked for when the joiner is added.` },
      ];
    },
    async create(scope, settings): Promise<MeetHostedChannel> {
      if (wire === undefined) throw new Error(`${MEET_HOSTED_ID}: it joins meetings in the running service only`);
      const { region } = MeetHostedSettingsSchema.parse(settings ?? {});
      const wiring = await wire(scope);
      const apiKey = await scope.secrets.get(HOSTED_SECRETS.apiKey);
      const signingSecret = await scope.secrets.get(HOSTED_SECRETS.signingSecret);
      const joiner = createMeetHostedJoiner({
        region,
        apiKey,
        signingSecret,
        voice: wiring.voice,
        bots: wiring.bots,
        maxMinutes: wiring.maxMinutes,
        clock,
        fetchImpl,
        async eventUrl() {
          const address = await wiring.publicBaseUrl();
          const routeId = await wiring.routeId();
          if (!https(address) || routeId === undefined) return undefined;
          return `${address.replace(/\/+$/, '')}${publicRoutePath('http', routeId, EVENTS_SUFFIX)}`;
        },
      });

      const slug = scope.id;
      const again = `Run cardea meetings joiners remove ${slug} ${MEET_HOSTED_ID}, then cardea meetings joiners add ${slug} ${MEET_HOSTED_ID}.`;
      const no = (reason: string, fix: string): JoinerCheck => ({ ok: false, reason, fix });
      const usable = async (key: Secret | undefined, signing: Secret | undefined): Promise<JoinerCheck> => {
        if (signing === undefined || !isSigningSecret(signing)) {
          return no(
            'the second value is not a signing secret; it starts with whsec_.',
            'Copy the workspace secret from the dashboard of the service and try again.',
          );
        }
        const listing = { method: 'GET', path: '/bot/', timeoutMs: CHECK_MS } as const;
        const answer = key && (await createBotService({ region, apiKey: key, clock, fetchImpl }).ask(listing));
        if (answer?.kind === 'ok') return { ok: true };
        if (answer === undefined || (answer.kind === 'refused' && [401, 403].includes(answer.status))) {
          return no(
            `the service does not take this key in the region ${region}.`,
            'Check the key, and the setting "region": a key belongs to the region of the account.',
          );
        }
        return no('the service did not answer the test of the key.', 'Try again in a minute.');
      };

      return {
        ...joiner,
        traits: Object.freeze({ kind: 'live', features: Object.freeze(['can_join_meeting'] as const) }),
        setup: () => setupText(region),
        acknowledge: ACKNOWLEDGE,
        async check(depth, typed) {
          if (!canSpeak(wiring.voice)) {
            return no('the receptionist has no voice to speak with in it.', `Run cardea settings wizard ${slug} tts.`);
          }
          const address = await wiring.publicBaseUrl();
          if (!https(address)) {
            return no(
              'Cardea has no public address, so the service cannot send it what is said.',
              `If you chose a public address already, run cardea start: the fixed free address is published then. Otherwise run cardea settings wizard ${slug} phone, or set an address of your own with cardea settings install set public_base_url.`,
            );
          }
          if (depth === 'reachable') {
            if (apiKey === undefined || signingSecret === undefined) return no('its key is not stored.', again);
            return { ok: true, says: 'its key is stored and Cardea has a public address.' };
          }
          const { outcome } = await checkReachable(address, fetchImpl ?? fetch, CHECK_MS);
          if (outcome !== 'reachable') {
            return no('Cardea does not answer at its public address.', 'Start it with cardea start and try again.');
          }
          if (depth === 'prepared') return { ok: true };
          const given = (name: string, stored: Secret | undefined) => typed?.get(name) ?? stored;
          return usable(given(HOSTED_SECRETS.apiKey, apiKey), given(HOSTED_SECRETS.signingSecret, signingSecret));
        },
        run: () => Promise.reject(new Error(ONLY_MEETINGS)),
        forward: () => Promise.reject(new Error(ONLY_MEETINGS)),
      };
    },
  };
}
