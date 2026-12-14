// Test-only text channels (channels plan 4.2): message-kind channel adapters a test can connect,
// start, fail, notify and route to. Nothing here reaches a network.
import type { AdapterDescriptor, RouteTemplate } from '@cardea/conversation';
import { z } from 'zod';
import type { ChannelContext, MessageChannelDescriptor } from '../../src/channels/kind.js';
import { runTextChannel } from '../../src/channels/text/index.js';
import type { ConversationHost, MessageChannelParts, MessageKindChannel } from '../../src/contracts/channel.js';
import type { ChannelIdentity } from '../../src/contracts/contact.js';

/** What a test sees of one created text channel. */
export interface TextChannelProbe {
  /** Each start: the scope it ran in and the signal it was given. */
  runs: { scopeId: string; signal: AbortSignal; host: ConversationHost }[];
  /** Each notice the channel was asked to send. */
  notices: { scopeId: string; text: string }[];
  /** The secret the adapter read from its scope when it was created. */
  tokens: (string | undefined)[];
  /** How many times each run's signal aborted. */
  aborts: number;
  /** The live audience the latest instance was given (channels plan 4.3). */
  audience?: () => string;
  /** Each request its http routes answered. */
  requests: { route: string; rawBody?: string }[];
}

export interface TextChannelOptions {
  /** Throws this reason when started. */
  failsOnStart?: string;
  /** Has no `notify`. */
  noNotify?: boolean;
  /** `notify` throws. */
  notifyThrows?: boolean;
  routes?: readonly RouteTemplate[];
  /** Serves a public route with this handler. */
  handle?: (request: unknown) => unknown;
  /** Begins this many sessions when it starts (each a placeholder contact). */
  sessions?: number;
  /** Runs once its signal aborts, before `run` returns: where it finishes and records its sessions. */
  onStop?: () => Promise<void>;
  /** The platform's name for where it is connected (a workspace or bot name): outside text. */
  label?: string;
  /** Is the text session runner over these parts, made with the context it is created with. */
  parts?: MessageChannelParts;
  /** How its accounts are named in a command; absent, they cannot be. */
  identity?: ChannelIdentity;
  /** Answers its http routes, recording each request with its raw body in `probe.requests`. */
  serveRoutes?: boolean;
}

/** A message-kind channel adapter for tests: one setting, one secret, one wizard step. */
export function textChannel(
  id: `channel.${string}`,
  probe: TextChannelProbe = newProbe(),
  opts: TextChannelOptions = {},
): MessageChannelDescriptor<'channel'> {
  const descriptor: AdapterDescriptor<'channel'> = {
    descriptorVersion: 1,
    id,
    capability: 'channel',
    title: `Test text channel ${id}`,
    summary: 'A text channel for tests.',
    firstParty: true,
    ...(opts.routes === undefined ? {} : { routes: opts.routes }),
    settingsVersion: 1,
    settingsSchema: z.strictObject({ workspace: z.string().min(1).max(64).optional() }),
    secrets: [{ name: 'BOT_TOKEN', purpose: 'Signs in to the test chat service.', required: true }],
    wizardSteps: [
      {
        id: `${id}-step`,
        title: 'Test chat service',
        fields: [
          { name: 'workspace', label: 'Workspace', kind: 'text', required: false },
          { name: 'BOT_TOKEN', label: 'Bot token', kind: 'secret', required: true },
        ],
      },
    ],
    doctor: async () => [{ level: 'ok', message: `${id} is ready` }],
    create: async (scope, _settings, context?: unknown) => {
      const live = (context as { audience?: () => string } | undefined)?.audience;
      if (live !== undefined) probe.audience = live;
      probe.tokens.push((await scope.secrets.get('BOT_TOKEN'))?.reveal());
      if (opts.parts !== undefined) return runTextChannel(opts.parts, context as ChannelContext);
      const adapter: MessageKindChannel & {
        notify?(notice: { text: string }): Promise<void>;
        handle?(request: unknown): unknown;
      } = {
        traits: { kind: 'message', features: [] },
        async run(host, signal) {
          if (opts.failsOnStart !== undefined) throw new Error(opts.failsOnStart);
          probe.runs.push({ scopeId: scope.id, signal, host });
          signal.addEventListener('abort', () => probe.aborts++, { once: true });
          for (let i = 0; i < (opts.sessions ?? 0); i++) {
            await host.begin({ channelSessionRef: `${id}-session-${i}`, contact: { id: `contact-${i}` } as never });
          }
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener('abort', () => resolve(), { once: true });
          });
          await opts.onStop?.();
        },
        async dispose() {},
        ...(opts.noNotify
          ? {}
          : {
              async notify(notice: { text: string }) {
                if (opts.notifyThrows) throw new Error('the test chat service is down');
                probe.notices.push({ scopeId: scope.id, text: notice.text });
              },
            }),
        ...(opts.handle === undefined ? {} : { handle: opts.handle }),
        ...(opts.label === undefined ? {} : { label: () => opts.label }),
        ...(opts.serveRoutes
          ? {
              routeHandlers: {
                http: Object.fromEntries(
                  (opts.routes ?? [])
                    .filter((route) => route.kind === 'http')
                    .map((route) => [
                      route.pathSuffix,
                      async (request: { rawBody?: Buffer | string }) => {
                        probe.requests.push({
                          route: route.pathSuffix,
                          ...(request.rawBody === undefined ? {} : { rawBody: request.rawBody.toString() }),
                        });
                        return { status: 200, headers: { 'content-type': 'text/plain' }, body: `handled by ${id}` };
                      },
                    ]),
                ),
                ws: {},
              },
            }
          : {}),
      };
      return adapter;
    },
  };
  return {
    ...descriptor,
    channelKind: 'message',
    ...(opts.identity === undefined ? {} : { identity: opts.identity }),
  };
}

export function newProbe(): TextChannelProbe {
  return { runs: [], notices: [], tokens: [], aborts: 0, requests: [] };
}
