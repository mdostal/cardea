// The `channel.a2a` descriptor (c4-a2a-exposure, channels plan 4.6): another agent can leave a message
// with a receptionist over the A2A protocol, held to the same rules as a caller. It needs no account
// anywhere: the operator adds each agent and makes its token here.
import type { RouteTemplate, Scope } from '@cardea/conversation';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runTextChannel, type TextTimers } from '../../../channels/text/runner.js';
import type { MessageChannelAdapter, RoutedAdapterInstance } from '../../../contracts/index.js';
import { createA2aChannel } from './channel.js';
import { A2A_ROUTE_CARD, A2A_ROUTE_ENDPOINT } from './endpoint.js';
import { A2A_CHANNEL_ID, A2aSettingsSchema } from './settings.js';
import { A2A_WIZARD_STEP } from './wizard.js';

export const A2A_ROUTES: readonly RouteTemplate[] = Object.freeze([
  { kind: 'http', method: 'GET', pathSuffix: A2A_ROUTE_CARD },
  { kind: 'http', method: 'POST', pathSuffix: A2A_ROUTE_ENDPOINT, rawBody: true },
] as const);

export type A2aChannelInstance = MessageChannelAdapter & RoutedAdapterInstance;

export type A2aChannelDescriptor = Omit<MessageChannelDescriptor<'channel'>, 'create'> & {
  create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<A2aChannelInstance>;
};

/** Builds the `channel.a2a` adapter descriptor. `timers` is a test seam. */
export function a2aChannelDescriptor(opts: { timers?: TextTimers } = {}): A2aChannelDescriptor {
  return {
    descriptorVersion: 1,
    id: A2A_CHANNEL_ID,
    capability: 'channel',
    channelKind: 'message',
    title: 'Other agents (A2A)',
    summary: 'Lets another AI agent leave a message over the A2A protocol, with a token you give it.',
    firstParty: true,
    routes: A2A_ROUTES,
    settingsVersion: 1,
    settingsSchema: A2aSettingsSchema,
    secrets: [],
    wizardSteps: [A2A_WIZARD_STEP],
    // Whether agents can reach it, and whether any has a token, is checked in `src/core/agent-peers.ts`.
    doctor: async () => [
      { level: 'ok', message: `${A2A_CHANNEL_ID} needs no account and no key; each agent gets its own token here.` },
    ],
    async create(_scope, settings, context) {
      if (context?.peers === undefined || context.publicAddress === undefined) {
        throw new Error(`${A2A_CHANNEL_ID}: it runs only as a connected channel of a receptionist`);
      }
      const { peers, publicAddress } = context;
      const a2a = createA2aChannel({
        settings: A2aSettingsSchema.parse(settings ?? {}),
        peers,
        publicAddress: () => publicAddress(),
        clock: context.clock,
        ...(opts.timers === undefined ? {} : { timers: opts.timers }),
        onError: context.onError,
      });
      const channel = runTextChannel(a2a.parts, {
        ...context,
        ...(opts.timers === undefined ? {} : { timers: opts.timers }),
      });
      return Object.assign(channel, { routeHandlers: { http: a2a.http } });
    },
  };
}
