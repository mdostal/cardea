// The connected text channels of the running service (channels plan 4.2): one ConnectedChannels per
// ready receptionist, started when the service starts, next to its phone channel, and stopped on
// drain (every signal aborted once, every `run` awaited). The settings are read again every few
// seconds, so a channel connected, re-audienced or disconnected from another process (a CLI call,
// an approval) starts, changes or stops here without a restart; a change made through this
// process's own operations syncs at once.
//
// A channel's sessions begin on the receptionist's own conversation host, opened on the first
// session and not before, under the channel's id: the same host, guard, limits and live side as a
// phone call. An operator who takes one over writes through the running channel's own `send`.
// Nothing here reads what a party wrote.
import type { AdapterDescriptor, Registry, Scope } from '@cardea/conversation';
import type { SlackOperatorMessage } from '../adapters/channel/chat-sdk/types.js';
import { TEXT_CONVERSATION_LIMITS } from '../channels/text/limits.js';
import type { HeldReplyDraft } from '../channels/text/runner.js';
import type { AgentPeers } from '../contracts/agent-peers.js';
import type { ConversationHost } from '../contracts/channel.js';
import type { DomainLookup } from '../contracts/domain-lookup.js';
import type { HomePath } from '../home/resolve.js';
import { readCalendarPolicy } from '../policy/store.js';
import { createRouteBindings } from '../public/binding.js';
import { type ChannelEntry, connectionKey } from '../settings/schema.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { messageOutput } from '../takeover/service.js';
import type { HomeRuntime } from './adapters.js';
import {
  type ConnectedChannels,
  type ConnectedChannelView,
  type ConnectedSettings,
  createConnectedChannels,
} from './connected-channels.js';
import { inboundTriage } from './inbound-triage.js';
import type { LiveSide } from './live-side.js';
import { mailMayLeave } from './outbound-mail.js';
import { openReceptionistRuntime, type StoredSettingsAccess } from './receptionist-runtime.js';

export interface ConnectedSideDeps {
  home: HomePath;
  registry: Registry;
  runtime(): HomeRuntime;
  settings: Pick<StoredSettingsAccess, 'document'>;
  live: LiveSide;
  /** The `channels` and `text` settings of one receptionist as stored now. */
  read(slug: Slug): Promise<ConnectedSettings>;
  /** How often the settings are read again; default 2 s. 0 turns the poll off. */
  pollMs?: number;
  warn(slug: string, error: unknown, message: string): void;
  /** The other agents that may talk to a receptionist. */
  peers?(slug: Slug): AgentPeers;
  /** The install's public address as stored now. */
  publicAddress?(): Promise<string | undefined>;
  /** The internal assistant's private replies on a receptionist's Slack (s18-operator-replies). */
  operatorReply?(slug: Slug, message: SlackOperatorMessage): Promise<boolean>;
  /** Keeps a reply for the operator (`replies.hold`, or stopped before sending) and tells them. */
  holdReply?(slug: Slug, channelId: string, draft: HeldReplyDraft): Promise<void>;
  /** A notice to the operator of one receptionist. */
  tell?(slug: Slug, text: string): Promise<void> | void;
  /** Test seam: the host a channel's sessions begin on, in place of the receptionist's own. */
  host?(slug: Slug, entry: ChannelEntry): Promise<{ host: ConversationHost; close(): Promise<void> }>;
  /** Test seam: the domain lookup inbound triage asks, in place of RDAP. */
  domains?(): DomainLookup;
}

export interface ConnectedSide {
  /** The connected channels of `slug`, when it is a ready receptionist of this service. */
  get(slug: string): ConnectedChannels | undefined;
  /** Every receptionist's connected channels, for `status` and `doctor`. */
  views(): { slug: string; channels: ConnectedChannelView[] }[];
  /** Starts the channels of every ready receptionist; one that fails is reported and the rest run. */
  start(slugs: readonly Slug[]): Promise<void>;
  /** Stops every channel; a second call waits for the first. */
  close(): Promise<void>;
}

export function createConnectedSide(deps: ConnectedSideDeps): ConnectedSide {
  const bySlug = new Map<string, ConnectedChannels>();
  let poll: ReturnType<typeof setInterval> | undefined;
  let closing: Promise<void> | undefined;

  /** The receptionist's own host, opened on the channel's first session. */
  const ownHost = (slug: Slug, entry: ChannelEntry) => {
    const operator = messageOutput({
      async send(sessionId, text) {
        const channel = bySlug.get(slug)?.instance(connectionKey(entry));
        if (channel?.send === undefined) throw new Error('the channel of this conversation is not running');
        await channel.send(sessionId, text);
      },
    });
    let opened: ReturnType<typeof openReceptionistRuntime> | undefined;
    const host: ConversationHost = {
      async begin(init) {
        opened ??= openReceptionistRuntime({
          home: deps.home,
          slug,
          runtime: deps.runtime(),
          registry: deps.registry,
          settings: deps.settings,
          path: {
            channelId: connectionKey(entry),
            channelKind: 'message',
            runtimeId: 'text',
            runtimeAudioRecording: false,
          },
          limits: TEXT_CONVERSATION_LIMITS,
          warn: (error, message) => deps.warn(slug, error, message),
          live: deps.live,
          operator,
        });
        return (await opened).host.begin(init);
      },
    };
    return Promise.resolve({
      host,
      async close() {
        if (opened !== undefined) await (await opened.catch(() => undefined))?.close();
      },
    });
  };

  /** The receptionist's contact-id salt, the one its phone calls use. */
  const salt = async (slug: Slug): Promise<string> => {
    const system = await openSystemStore(deps.home);
    const stores = new ReceptionistStores(deps.home, system);
    try {
      return await ensureContactSalt(await stores.get(slug));
    } finally {
      await stores.closeAll();
      await system.close();
    }
  };

  /** The public route of a channel that has one, made on its first start and the same after that. */
  const bindRoute = async (slug: Slug, adapterId: string): Promise<void> => {
    const system = await openSystemStore(deps.home);
    try {
      const row = await system.getReceptionist(slug);
      if (row !== undefined) await createRouteBindings(system).bindRoute({ receptionistId: row.id }, adapterId);
    } finally {
      await system.close();
    }
  };

  const syncAll = async (): Promise<void> => {
    await Promise.all([...bySlug.values()].map((channels) => channels.sync()));
  };

  return {
    get: (slug) => bySlug.get(slug),
    views: () => [...bySlug.entries()].map(([slug, channels]) => ({ slug, channels: channels.list() })),
    async start(slugs) {
      for (const slug of slugs) {
        if (bySlug.has(slug)) continue;
        const pairing = deps.live.pairing?.(slug);
        const channels = createConnectedChannels({
          runtime: deps.runtime,
          slug,
          registry: deps.registry,
          read: () => deps.read(slug),
          scopeFor: (adapter: AdapterDescriptor<string>): Promise<Scope> =>
            deps.runtime().access.scopeFor(slug, adapter),
          store: () => deps.runtime().access.storeOf(slug),
          salt: () => salt(slug),
          bus: deps.live.bus,
          ...(pairing === undefined ? {} : { resolveContact: pairing.resolveContact, pairing: pairing.text }),
          ...(deps.peers === undefined ? {} : { peers: deps.peers(slug) }),
          ...(deps.publicAddress === undefined ? {} : { publicAddress: deps.publicAddress }),
          ...(deps.operatorReply === undefined
            ? {}
            : {
                operatorReply: (message: SlackOperatorMessage) =>
                  deps.operatorReply?.(slug, message) ?? Promise.resolve(false),
              }),
          bindRoute: (adapterId) => bindRoute(slug, adapterId),
          // Every mail Cardea sends passes the leak guard with this receptionist's own policy (PANT-2940).
          async outbound(draft, refused) {
            const policy = readCalendarPolicy(deps.home, slug)?.policy;
            const opened = await openReceptionistFile(deps.home, slug);
            try {
              return await mailMayLeave({ policy, store: opened.store, ...draft, refused });
            } finally {
              await opened.close();
            }
          },
          triage: inboundTriage({
            home: deps.home,
            slug,
            runtime: deps.runtime,
            ...(deps.domains === undefined ? {} : { domains: deps.domains() }),
          }),
          ...(deps.holdReply === undefined
            ? {}
            : {
                onHoldReply: (channelId: string, draft: HeldReplyDraft) =>
                  deps.holdReply?.(slug, channelId, draft) ?? Promise.resolve(),
              }),
          tell: (text) => deps.tell?.(slug, text),
          host: (entry) => (deps.host ?? ownHost)(slug, entry),
          warn: (error, message) => deps.warn(slug, error, message),
        });
        bySlug.set(slug, channels);
        // A receptionist that is being removed answers no chat more and its settings are not read again.
        const stop = async () => {
          await channels.close();
          bySlug.delete(slug);
          release();
        };
        const release = deps.live.hold(slug, { refuse: () => void stop(), activeCalls: () => 0, stop });
      }
      await syncAll();
      const every = deps.pollMs ?? 2000;
      if (every > 0 && poll === undefined) {
        poll = setInterval(() => {
          void syncAll().catch(() => undefined);
        }, every);
        poll.unref?.();
      }
    },
    close() {
      closing ??= (async () => {
        if (poll !== undefined) clearInterval(poll);
        await Promise.all([...bySlug.values()].map((channels) => channels.close()));
      })();
      return closing;
    },
  };
}

type Resolved = { ok: true; adapterId: string; instance: unknown } | { ok: false; reason: string };

/**
 * The public mount's lookup with the connected text channels in front of the resolver: a bound
 * adapter id that is a running connected channel of the scope is answered by that instance; any
 * other id goes to the resolver, whose answer names its own adapter, so a binding left over from a
 * stopped or disconnected channel names an id the answer does not have and the mount refuses it.
 * A joiner that declares routes is answered by the instance of a meeting it is in, and by none when it
 * is in no meeting: nothing is created for a request.
 */
export function channelAwareResolve(
  resolve: (scopeId: string, capability: string) => Promise<Resolved>,
  channelsOf: (scopeId: string) => Pick<ConnectedChannels, 'instance'> | undefined,
  joinerOf: (scopeId: string, adapterId: string) => unknown = () => undefined,
): (scopeId: string, capability: string, adapterId?: string) => Promise<Resolved> {
  return async (scopeId, capability, adapterId) => {
    if (adapterId !== undefined) {
      const instance = channelsOf(scopeId)?.instance(adapterId) ?? joinerOf(scopeId, adapterId);
      if (instance !== undefined) return { ok: true, adapterId, instance };
    }
    return resolve(scopeId, capability);
  };
}
