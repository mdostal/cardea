// The text channels a receptionist has connected (channels plan 4.2), started side by side with its
// phone channel. For one receptionist this module reads `channels`, creates each entry's adapter
// from the registry with the values the text session runner takes (the audience and the `text` limits
// read live, the contact salt, a clock, the contact resolver and the event bus), calls its `run(host, signal)` under its own abort signal and keeps the running
// instances by adapter id. One entry that cannot start is kept as `failed` with its reason and the
// others run. `sync()` reads the settings again: a new entry starts, a removed one stops, and a
// changed audience is what the next `audience()` call returns, with no restart. Stopping aborts each
// signal once and waits for `run` to settle, so a runner finishes its open sessions first.
//
// It reads the settings, so it lives with the composition and not under `channels/`, which the
// visitor-facing model reaches (B5.27). Nothing here talks to a platform: the adapter does, inside `run`. Reasons are fixed texts or an
// adapter's own error message; nothing a party wrote is kept.

import type { AdapterDescriptor, Clock, Registry, Scope } from '@cardea/conversation';
import { type Autonomy, effectiveAutonomy } from '../channels/autonomy.js';
import { type ChannelContext, channelKindOf, type OutboundDraft } from '../channels/kind.js';
import type { TextPairing } from '../channels/pairing.js';
import type { TextChannelLimits } from '../channels/text/limits.js';
import type { ApprovedReply, HeldReplyDraft } from '../channels/text/runner.js';
import type { AgentPeers } from '../contracts/agent-peers.js';
import type { ConversationHost, LiveConversation } from '../contracts/channel.js';
import type { MailFinder } from '../contracts/mail-finder.js';
import type { HeldDraftContent } from '../contracts/send-approvals.js';
import { noteInbound } from '../dispatch/service.js';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { channelRecord } from '../outgoing/channel.js';
import type { MailSearch } from '../outgoing/found-mail.js';
import { createGate, gateOf } from '../outgoing/gate.js';
import { serveMailbox } from '../outgoing/mailboxes.js';
import type { PolicyRefusal } from '../policy/leak-guard.js';
import { mailboxReplies } from '../replies/mailbox.js';
import { cardeaMaySend } from '../replies/review.js';
import { noteHeard } from '../replies/review-store.js';
import type { SendHow } from '../replies/store.js';
import { channelProblem } from '../settings/channels.js';
import {
  type Audience,
  type ChannelEntry,
  connectionKey,
  effectiveRepliesHold,
  TEXT_LIMITS,
  type TextLimits,
} from '../settings/schema.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { installMemoryForScopeStorage, storeForScopeStorage } from '../store/storage.js';
import { threadOwners } from '../threads/owners.js';
import type { MailTriage } from '../triage/mail.js';
import type { HomeRuntime } from './adapters.js';
import { accountDescriptor, accountScope } from './connection-secrets.js';
import { chosenContactCheck } from './contact-check.js';
import { fileMailedOnePager } from './one-pager-mail.js';
import { outreachGuard } from './outreach.js';

/** `connecting` is a channel that is started and has no connection to its platform: it keeps trying. */
export type ChannelState = 'running' | 'connecting' | 'failed' | 'not_started';

/** One connected channel as `status`, `doctor` and `channels.list` show it. */
export interface ConnectedChannelView {
  /** The connection key: the adapter id, or `<adapter>:<account>` for another account (PANT-2937). */
  readonly id: string;
  readonly kind: 'message' | 'live';
  readonly audience: Audience;
  readonly state: ChannelState;
  /** Why it is not running; a fixed text or the adapter's own error message. */
  readonly reason?: string;
  /** Sessions begun on it since the local midnight of the clock. */
  readonly sessionsToday: number;
}

/** What a running text channel may offer besides `run`: the operator's own lines, and notices to them. */
export interface ChannelInstance {
  run(host: ConversationHost, signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
  /** Shows a line on a live session, outside a model turn (ui-takeover-ops). */
  send?(sessionId: string, text: string): Promise<void>;
  /**
   * Prepares a new mail as a held draft for a dispatch (PANT-2939): to one person, never sent from here.
   * Present on a mail connection.
   */
  compose?(message: {
    to: string;
    subject: string;
    text: string;
    sessionId: string;
    contactId: string;
    thread?: string | undefined;
  }): Promise<{ thread: string; held: string }>;
  /** Sends an approved held reply, through the check before sending (s46-gate). */
  sendReply?(reply: ApprovedReply): Promise<{ text: string }>;
  /**
   * Sends a held reply that the platform holds as a draft, once the operator approved it (PANT-2940):
   * the text that left. Throws, with nothing sent, when it may not go.
   */
  sendHeld?(heldId: string, how?: SendHow): Promise<{ text: string }>;
  /**
   * Writes a mail draft that Cardea kept into the mailbox, after a yes, on a connection that only drafts
   * (s46-approve): the operator sends it there. Throws, with nothing written, when it may not go on top of what is out.
   */
  writeHeld?(heldId: string, how?: SendHow): Promise<void>;
  /** A held mail draft as the mailbox holds it now (PANT-3807), or as Cardea keeps it. */
  heldDraft?(heldId: string): Promise<HeldDraftContent>;
  /** Sends a held draft only if it is exactly what Human Review approved; refusals are `NotSentError`. */
  sendApproved?(heldId: string, exact: HeldDraftContent, how?: SendHow): Promise<{ text: string }>;
  /** Resumes a session that was waiting for a held reply to be approved or dropped. */
  resumeHeldReply?(sessionId: string): void;
  notify?(notice: { text: string }): Promise<void>;
  /**
   * Sends one mail to the connection's own mailbox address and nobody else (the daily brief, PANT-3340).
   * Present on a Gmail connection.
   */
  toSelf?(subject: string, text: string): Promise<void>;
  /** The mail of this connection with one address (s46-gmail), for the check before sending. */
  searchMail?: MailSearch;
  /** The whole mailbox of a mail connection, old mail included, for `mail.search` and `mail.thread` (PANT-5010). */
  findMail?: MailFinder;
  /** The handlers of its public routes, when it serves any. */
  readonly routeHandlers?: unknown;
  /** Its connection to the platform, for an adapter that keeps one: `stopped` is one it gave up. */
  status?(): 'running' | 'reconnecting' | 'stopped';
}

/** The settings this module reads, as stored now. */
/**
 * Whether a connection holds its replies for the operator: its own `replies.hold` (or the receptionist's
 * default), or `human_review.reply` on a channel Cardea sends itself (PANT-3807), so no reply goes out
 * there without the owner's approval.
 */
export function holdsReplies(
  stored: Pick<ConnectedSettings, 'humanReviewReply' | 'repliesHoldDefault'>,
  entry: ChannelEntry,
): boolean {
  if (stored.humanReviewReply === true && cardeaMaySend(connectionKey(entry))) return true;
  return effectiveRepliesHold(
    entry,
    stored.repliesHoldDefault === undefined ? undefined : { replies: { hold: stored.repliesHoldDefault } },
  );
}

export interface ConnectedSettings {
  channels: readonly ChannelEntry[];
  text: TextLimits;
  repliesHoldDefault?: boolean;
  /**
   * `human_review.reply` is on (PANT-3807): every reply Cardea would send itself is held so it can be filed with
   * Human Review, whatever `replies.hold` says. Channels where the owner sends by hand are left as they are.
   */
  humanReviewReply?: boolean;
  expireDays?: number;
  /**
   * `level` is responding and `response_rules.may_respond` is true (PANT-2940). Anything past
   * observe-only needs it; absent counts as false.
   */
  responding?: boolean;
}

export interface ConnectedChannelsDeps {
  runtime?(): HomeRuntime;
  slug: string;
  registry: Registry;
  /** The receptionist's `channels` and `text` settings as stored now. */
  read(): Promise<ConnectedSettings>;
  /** The adapter's scope under this receptionist: its secrets and directory. */
  scopeFor(adapter: AdapterDescriptor<string>): Promise<Scope>;
  /** The conversation host a channel's sessions begin on; closed when the channel stops. */
  host(entry: ChannelEntry): Promise<{ host: ConversationHost; close(): Promise<void> }>;
  clock?: Clock;
  /** The receptionist's contact-id salt, asked when a channel starts. */
  salt(): Promise<string>;
  /** Where the runner publishes its session notes. */
  bus?: ConversationEventBus;
  /** The contact a platform alias belongs to (knowledge/contact-links.ts); without it, itself. */
  resolveContact?(aliasId: string): string | Promise<string>;
  /** Linking a chat account to a phone by a code (channels/pairing.ts). */
  pairing?: TextPairing;
  /** The other agents that may talk to this receptionist (core/agent-peers.ts). */
  peers?: AgentPeers;
  /** The install's public address as stored now. */
  publicAddress?(): Promise<string | undefined>;
  /** The internal assistant's private replies on Slack (s18-operator-replies), read before the conversation. */
  operatorReply?(message: import('../adapters/channel/chat-sdk/types.js').SlackOperatorMessage): Promise<boolean>;
  /** Makes sure the public routes of a channel that serves any are bound to this receptionist. */
  bindRoute?(adapterId: string): Promise<void>;
  /**
   * The leak guard for a mail Cardea is about to send (PANT-2940); refusals go to `refused`. Without
   * it, a mail channel sends nothing.
   */
  outbound?(draft: OutboundDraft, refused: (refusal: PolicyRefusal) => void): Promise<boolean>;
  /**
   * The receptionist's own file, for the record and the check before sending (s46-gate). Most channels keep nothing
   * of their own there, so it is not reached through the adapter's storage. Without it a channel sends nothing.
   */
  store?(): Promise<ReceptionistStore>;
  /** Tells the operator, in words of ours, of a send whose end is not known. */
  tell?(text: string): Promise<void> | void;
  /** Stores a reply that waits: `replies.hold` is on for the channel, or the check before sending stopped it. */
  onHoldReply?(channelId: string, draft: HeldReplyDraft): Promise<void>;
  /**
   * Inbound triage of a mail connection (PANT-2985), over the receptionist's own store and under the
   * connection's key. The running service always gives it; without it a mail connection routes nothing.
   */
  triage?(store: Store, connection: string): MailTriage;
  /** Receives failures, never anything a party wrote. */
  warn?(error: unknown, message: string): void;
  /** How long a stop waits for `run` to settle before it disposes anyway; default 10 s. */
  stopWaitMs?: number;
}

export interface ConnectedChannels {
  readonly slug: string;
  /** Every connected channel in settings order. */
  list(): ConnectedChannelView[];
  /**
   * The running instance of a connection, by its key (the adapter id for the default account), or
   * undefined when it is not connected or not running.
   */
  instance(key: string): ChannelInstance | undefined;
  /** The running channels whose audience is `audience`. */
  running(audience?: Audience): { id: string; instance: ChannelInstance }[];
  /** Reads the settings again and starts, stops or re-audiences channels to match. */
  sync(): Promise<void>;
  /** Stops one connection, by its key: aborts its signal, waits for `run` to finish, disposes it. */
  stop(key: string): Promise<void>;
  /** Stops every channel; a second call waits for the first. */
  close(): Promise<void>;
}

interface Held {
  entry: ChannelEntry;
  audience: Audience;
  /** What the connection may do now (PANT-2940): read live by the adapter, like the audience. */
  autonomy: Autonomy;
  repliesHold: boolean;
  state: Exclude<ChannelState, 'connecting'>;
  reason?: string;
  /** What the adapter last reported while it had no connection: why, most often. */
  trouble?: string;
  instance?: ChannelInstance;
  abort?: AbortController;
  running?: Promise<void>;
  closeHost?: () => Promise<void>;
  /** Takes the mailbox away from the check before sending, with what was read of it. */
  closeMail?: () => Promise<void>;
  sessions: { day: string; count: number };
  stopping?: Promise<void>;
}

const DEFAULT_LIMITS = Object.fromEntries(
  Object.entries(TEXT_LIMITS).map(([key, bound]) => [key, bound.default]),
) as TextLimits;

const REASON_MAX = 200;
/** An error's own message on one line, for a person to read. */
const reasonOf = (error: unknown): string =>
  String((error as Error)?.message ?? error)
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, REASON_MAX);

/** The stored `text` settings under the names the runner uses. */
const runnerLimits = (text: TextLimits): TextChannelLimits => ({
  idleMinutes: text.idle_minutes,
  messagesPerMinute: text.messages_per_minute,
  sessionsPerDay: text.sessions_per_contact_day,
  connectionSessionsPerDay: text.sessions_per_day,
});

function isInstance(value: unknown): value is ChannelInstance {
  const v = value as Partial<ChannelInstance> | null;
  return typeof v?.run === 'function' && typeof v.dispose === 'function';
}

/** An adapter that keeps no connection to lose has no `status`, and is connected as long as it runs. */
const connectionOf = (item: Held) => item.instance?.status?.() ?? 'running';

/** The state a person is told, which for a started channel is the state of its connection. */
function shown(item: Held): { state: ChannelState; reason?: string } {
  const started = item.state === 'running' && item.stopping === undefined;
  const connection = started ? connectionOf(item) : 'running';
  if (connection === 'running') {
    return { state: item.state, ...(item.reason === undefined ? {} : { reason: item.reason }) };
  }
  if (connection === 'stopped')
    return { state: 'failed', reason: item.trouble ?? `${connectionKey(item.entry)} stopped by itself` };
  return { state: 'connecting', ...(item.trouble === undefined ? {} : { reason: item.trouble }) };
}

/** The text channels of one receptionist. Nothing starts until the first `sync()`. */
export function createConnectedChannels(deps: ConnectedChannelsDeps): ConnectedChannels {
  const clock = deps.clock ?? { now: () => Date.now() };
  const warn = deps.warn ?? (() => {});
  const resolveContact = deps.resolveContact ?? ((aliasId: string) => aliasId);
  const held = new Map<string, Held>();
  let limits: TextLimits = DEFAULT_LIMITS;
  let closed: Promise<void> | undefined;
  let syncing: Promise<void> = Promise.resolve();

  const today = () => new Date(clock.now()).toDateString();

  /** Counts each session a channel begins, so `channels.list` can say how many there were today. */
  const counted = (item: Held, host: ConversationHost): ConversationHost => ({
    async begin(init): Promise<LiveConversation> {
      const conversation = await host.begin(init);
      const day = today();
      item.sessions = item.sessions.day === day ? { day, count: item.sessions.count + 1 } : { day, count: 1 };
      return conversation;
    },
  });

  const start = async (item: Held): Promise<void> => {
    const problem = channelProblem(item.entry, deps.registry);
    const adapter = deps.registry.get(item.entry.id);
    if (problem !== undefined || adapter === undefined) {
      item.state = 'failed';
      item.reason = problem ?? `unknown adapter ${item.entry.id}`;
      return;
    }
    const key = connectionKey(item.entry);
    const { account } = item.entry;
    try {
      const onHoldReply = deps.onHoldReply;
      const context: ChannelContext = {
        salt: await deps.salt(),
        audience: () => item.audience,
        autonomy: () => item.autonomy,
        repliesHold: () => item.repliesHold,
        ...(onHoldReply === undefined ? {} : { onHoldReply: (draft) => onHoldReply(key, draft) }),
        limits: () => runnerLimits(limits),
        clock,
        resolveContact,
        ...(deps.pairing === undefined ? {} : { pairing: deps.pairing }),
        ...(deps.peers === undefined ? {} : { peers: deps.peers }),
        ...(deps.publicAddress === undefined ? {} : { publicAddress: deps.publicAddress }),
        ...(deps.operatorReply === undefined || adapter.id !== 'channel.slack'
          ? {}
          : { operatorReply: deps.operatorReply }),
        ...(deps.bus === undefined ? {} : { events: { bus: deps.bus, scopeId: deps.slug, channelId: key } }),
        ...(account === undefined ? {} : { account }),
        ...(deps.tell === undefined ? {} : { tell: deps.tell }),
        outbound: async (draft) => {
          if (deps.outbound === undefined) return false;
          return deps.outbound(draft, (refusal) => {
            if (deps.bus === undefined) return;
            emitSafely(deps.bus, {
              type: 'policy.refused',
              scopeId: deps.slug,
              sessionId: draft.sessionId,
              channel: { id: key, kind: 'message' },
              data: { ...refusal },
            });
          });
        },
        onError: (error) => {
          if (connectionOf(item) !== 'running') item.trouble = reasonOf(error);
          warn(error, 'a text channel could not deliver or record');
        },
      };
      const settings = adapter.settingsSchema.parse(item.entry.settings);
      const create = adapter.create as (scope: Scope, settings: unknown, context: ChannelContext) => Promise<unknown>;
      // Another account of the adapter reads its own secrets under the adapter's names (PANT-2937).
      const scope = accountScope(await deps.scopeFor(accountDescriptor(adapter, account)), account);
      // Every message heard changes its conversation's state, so an approval given in Human Review before it
      // no longer counts (PANT-3807). Only the reference and a count are kept, never the text.
      const heardStore = await deps.store?.();
      if (heardStore) {
        context.record = channelRecord(heardStore, context.salt, key);
        context.gate = gateOf(
          createGate(heardStore, {
            salt: context.salt,
            now: () => clock.now(),
            warn,
            ...(deps.tell === undefined ? {} : { tell: deps.tell }),
            contactCheck: () => chosenContactCheck(deps.runtime, deps.slug, heardStore),
          }),
          key,
        );
        context.taken = (event) => {
          noteHeard(heardStore, key, event.thread.id, event.messageRef, new Date(clock.now())).catch((error) =>
            warn(error, 'a heard message could not be noted for Human Review'),
          );
        };
      }
      if ((adapter.id === 'channel.gmail' || adapter.id === 'channel.imap') && scope.storage) {
        const store = storeForScopeStorage(scope.storage);
        if (store && deps.runtime) context.stayOut = outreachGuard(deps.runtime(), deps.slug, store, adapter.id);
        if (store) context.mailbox = mailboxReplies(store, key, (await deps.read()).expireDays ?? 7);
        if (store) context.threads = threadOwners(store, key);
        if (store)
          context.dispatch = {
            // A reply in a thread a dispatch started also stops an approval of a follow-up there (PANT-3807).
            inbound: async (event) => {
              await noteHeard(store, key, event.thread, event.ref, new Date(clock.now()));
              await noteInbound(store, { connection: key, ...event });
            },
          };
        // A heard-out seller's or would-be partner's mailed page goes onto their record (PANT-3540).
        const memory = installMemoryForScopeStorage(scope.storage);
        if (store && memory) {
          const receptionistId = (store as { receptionistId?: string }).receptionistId ?? deps.slug;
          context.onePager = {
            inbound: async (mail) => {
              await fileMailedOnePager(memory, receptionistId, mail, new Date(clock.now()).toISOString());
            },
          };
        }
        if (store && deps.triage) context.triage = deps.triage(store, key);
      }
      const instance = await create(scope, settings, context);
      if (!isInstance(instance)) throw new Error(`${key} did not create a channel`);
      const opened = await deps.host(item.entry);
      const abort = new AbortController();
      item.instance = instance;
      if (heardStore && instance.searchMail) item.closeMail = serveMailbox(heardStore, key, instance.searchMail);
      item.abort = abort;
      item.closeHost = opened.close;
      // An adapter may declare a route that this connection does not serve (Slack over its socket).
      if (instance.routeHandlers !== undefined) await deps.bindRoute?.(adapter.id);
      item.state = 'running';
      delete item.reason;
      item.running = instance.run(counted(item, opened.host), abort.signal).then(
        () => {
          // A channel that returns before it is stopped is no longer running.
          if (!abort.signal.aborted) failed(item, `${key} stopped by itself`);
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          warn(error, 'a text channel stopped with an error');
          failed(item, (error as Error)?.message ?? 'the channel failed');
        },
      );
    } catch (error) {
      warn(error, 'a text channel did not start');
      failed(item, (error as Error)?.message ?? 'the channel failed to start');
    }
  };

  const failed = (item: Held, reason: string): void => {
    if (item.stopping !== undefined) return;
    item.state = 'failed';
    item.reason = reason;
    void release(item);
  };

  /** Disposes what a channel holds; safe to call twice. */
  const release = async (item: Held): Promise<void> => {
    const { instance, closeHost, closeMail } = item;
    delete item.closeMail;
    await closeMail?.().catch((error: unknown) => warn(error, 'what was read of a mailbox could not be cleared'));
    delete item.instance;
    delete item.closeHost;
    await instance?.dispose().catch((error: unknown) => warn(error, 'a text channel failed to dispose'));
    await closeHost?.().catch((error: unknown) => warn(error, 'a text channel host failed to close'));
  };

  const stopHeld = (item: Held): Promise<void> => {
    item.stopping ??= (async () => {
      const { abort, running } = item;
      if (abort !== undefined && !abort.signal.aborted) abort.abort();
      if (running !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, deps.stopWaitMs ?? 10_000);
          timer.unref?.();
        });
        await Promise.race([running, waited]);
        clearTimeout(timer);
      }
      await release(item);
      if (item.state === 'running') item.state = 'not_started';
    })();
    return item.stopping;
  };

  const doSync = async (): Promise<void> => {
    if (closed !== undefined) return;
    let stored: ConnectedSettings;
    try {
      stored = await deps.read();
    } catch (error) {
      warn(error, 'the connected channels could not be read');
      return;
    }
    limits = stored.text;
    const wanted = new Map(stored.channels.map((entry) => [connectionKey(entry), entry]));
    for (const [id, item] of held) {
      if (!wanted.has(id)) {
        await stopHeld(item);
        held.delete(id);
      }
    }
    for (const entry of stored.channels) {
      const hold = holdsReplies(stored, entry);
      const autonomy = effectiveAutonomy(entry, stored.responding === true).mode;
      const item = held.get(connectionKey(entry));
      if (item === undefined) {
        const fresh: Held = {
          entry,
          audience: entry.audience,
          autonomy,
          repliesHold: hold,
          state: 'not_started',
          sessions: { day: today(), count: 0 },
        };
        held.set(connectionKey(entry), fresh);
        await start(fresh);
        continue;
      }
      item.audience = entry.audience;
      item.autonomy = autonomy;
      item.repliesHold = hold;
      // What was wrong before it connected says nothing about the next time.
      if (connectionOf(item) === 'running') delete item.trouble;
      // New settings restart the channel with them; so does an entry still stored after its channel
      // was stopped on its own (a disconnect that then changed nothing).
      const stoppedAlone = item.stopping !== undefined && item.state === 'not_started';
      if (stoppedAlone || JSON.stringify(item.entry.settings) !== JSON.stringify(entry.settings)) {
        await stopHeld(item);
        const fresh: Held = {
          entry,
          audience: entry.audience,
          autonomy,
          repliesHold: hold,
          state: 'not_started',
          sessions: item.sessions,
        };
        held.set(connectionKey(entry), fresh);
        await start(fresh);
      }
    }
  };

  return {
    slug: deps.slug,
    list() {
      const day = today();
      return [...held.values()].map((item) => ({
        id: connectionKey(item.entry),
        kind: channelKind(deps.registry, item.entry.id),
        audience: item.audience,
        ...shown(item),
        sessionsToday: item.sessions.day === day ? item.sessions.count : 0,
      }));
    },
    instance(key) {
      const item = held.get(key);
      return item?.state === 'running' ? item.instance : undefined;
    },
    running(audience) {
      return [...held.values()]
        .filter((item) => item.state === 'running' && item.instance !== undefined)
        .filter((item) => audience === undefined || item.audience === audience)
        .map((item) => ({ id: connectionKey(item.entry), instance: item.instance as ChannelInstance }));
    },
    sync() {
      syncing = syncing.then(doSync, doSync);
      return syncing;
    },
    async stop(key) {
      const item = held.get(key);
      if (item !== undefined) await stopHeld(item);
    },
    close() {
      closed ??= (async () => {
        await syncing.catch(() => undefined);
        await Promise.all([...held.values()].map((item) => stopHeld(item)));
      })();
      return closed;
    },
  };
}

function channelKind(registry: Registry, id: string): 'message' | 'live' {
  const adapter = registry.get(id);
  return adapter === undefined ? 'message' : channelKindOf(adapter);
}
