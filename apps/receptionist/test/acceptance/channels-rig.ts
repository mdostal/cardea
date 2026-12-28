// One install with a phone number, three text channels and the agent channel on one receptionist, for the
// acceptance of the channels epic (c4-channels-acceptance). Everything is the real service as `cardea init`,
// `cardea channels connect` and `cardea start` make it; only the other end of each wire is a fake: the
// carrier, Slack, Telegram, Discord and the model. The other agent is a plain HTTP client on the public
// listener. Nothing reaches a network. Every token is a marker that a scan can look for, every person,
// account and workspace is invented, and the phone numbers are fictional.
import {
  type AdapterDescriptor,
  type LlmAdapter,
  type LlmRequest,
  type Scope,
  Secret,
  type TurnDecision,
  TurnDecisionSchema,
} from '@cardea/conversation';
import { expect } from 'vitest';
import { A2A_CHANNEL_ID } from '../../src/adapters/channel/a2a/settings.js';
import { discordChannelDescriptor } from '../../src/adapters/channel/discord/descriptor.js';
import { slackChannelDescriptor } from '../../src/adapters/channel/slack/descriptor.js';
import { telegramChannelDescriptor } from '../../src/adapters/channel/telegram/descriptor.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { listContactLinks } from '../../src/knowledge/contact-links.js';
import { readReceptionistFile } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { message, type Rpc, textsOf } from '../adapters/channel/a2a/rig.js';
import { slug as toSlug } from '../store/fixtures.js';
import { FakeDiscordHarness } from '../support/fake-discord.js';
import { SLUG } from '../support/fake-providers.js';
import { FakeSlackHarness } from '../support/fake-slack.js';
import { FakeTelegram } from '../support/fake-telegram.js';
import { livePhone, OTHER_SLUG, until } from '../support/live-phone.js';

export { OTHER_SLUG, SLUG, until };
export const SLACK = 'channel.slack';
export const TELEGRAM = 'channel.telegram';
export const DISCORD = 'channel.discord';
export const A2A = A2A_CHANNEL_ID;
export const PHONE = 'channel.phone-twilio';
/** The three text platforms, in the order they were built. */
export const PLATFORMS = [SLACK, TELEGRAM, DISCORD] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Where operator notices go on each platform. */
export const NOTICES: Readonly<Record<Platform, string>> = {
  [SLACK]: 'D0OPERATOR',
  [TELEGRAM]: '7000009',
  [DISCORD]: '700000000000000009',
};

/** What the person types for each secret. No value has the shape of a token a provider would give out. */
export const TYPED: Readonly<Record<Platform, Readonly<Record<string, string>>>> = {
  [SLACK]: {
    BOT_TOKEN: ['xoxb', 'MARKER', 'slack', 'bot'].join('-'),
    APP_TOKEN: ['xapp', '1', 'MARKER', 'slack', 'app'].join('-'),
    SIGNING_SECRET: 'MARKERslackSigningInvented01',
    NOTICE_DESTINATION: NOTICES[SLACK],
  },
  [TELEGRAM]: {
    BOT_TOKEN: ['8000001', 'MARKER_telegram_bot_token_invented_01'].join(':'),
    NOTICE_DESTINATION: NOTICES[TELEGRAM],
  },
  [DISCORD]: {
    BOT_TOKEN: ['MARKERdiscordInvented', 'MARKER', 'MARKER_discord_bot_token_invented_01'].join('.'),
    NOTICE_DESTINATION: NOTICES[DISCORD],
  },
};
/** Every platform secret that was typed. A notice destination is an address, not a credential. */
export const PLATFORM_SECRETS = PLATFORMS.flatMap((id) =>
  Object.entries(TYPED[id])
    .filter(([name]) => name !== 'NOTICE_DESTINATION')
    .map(([, value]) => value),
);

/** The person at the terminal: confirms, approves, and types what the platform gave them. */
export const personFor = (adapter: string) => ({
  isTerminal: true,
  confirm: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
  askSecret: async ({ name }: { name: string }) => {
    const value = TYPED[adapter as Platform]?.[name];
    return value === undefined ? undefined : Secret.of(value);
  },
});

/** One person's account on a platform, as the platform names it. */
export interface Account {
  platform: Platform;
  /** The platform's own id of the account. */
  id: string;
  /** The same as `contacts identities link` takes it. */
  externalId: string;
  displayName?: string;
}
export const slackAccount = (id = 'U0RILEY'): Account => ({ platform: SLACK, id, externalId: `T0EXAMPLE:${id}` });
export const telegramAccount = (id = '7000001'): Account => ({ platform: TELEGRAM, id, externalId: id });
export const discordAccount = (id = '300000000000000001'): Account => ({ platform: DISCORD, id, externalId: id });
export const accountOn = (platform: Platform): Account =>
  platform === SLACK ? slackAccount() : platform === TELEGRAM ? telegramAccount() : discordAccount();

/** The words of the other party in the turn the model is asked about. */
export const partyText = (req: LlmRequest<unknown>): string =>
  req.input.context.flatMap((p) => (p.type === 'text' && p.origin === 'party' ? [p.text] : [])).join(' ');
/** What the model is told is remembered. */
export const memoryText = (req: LlmRequest<unknown>): string =>
  req.input.context.flatMap((p) => (p.type === 'text' && p.origin === 'memory' ? [p.text] : [])).join('\n');

export type Brain = (said: string, req: LlmRequest<TurnDecision>) => TurnDecision;

/** A model that answers by what was said, and summarises a conversation as its other party's words. */
export function thinking(brain: Brain): LlmAdapter & { readonly turns: LlmRequest<TurnDecision>[] } {
  const turns: LlmRequest<TurnDecision>[] = [];
  return {
    id: 'llm.openai',
    turns,
    async generate<T>(req: LlmRequest<T>) {
      const usage = { inputTokens: 1, outputTokens: 1 };
      const done = { usage, finishReason: 'stop' as const, model: 'scripted' };
      const isTurn = (req.schema as unknown) === TurnDecisionSchema || !req.schema.safeParse({ summary: 'x' }).success;
      if (!isTurn) return { value: { summary: partyText(req) || 'They wrote.' } as T, ...done };
      const turn = req as unknown as LlmRequest<TurnDecision>;
      turns.push({ ...turn, history: turn.history.map((line) => ({ ...line })) });
      return { value: brain(partyText(req), turn) as T, ...done };
    },
  };
}

/** The fakes of the three platforms as one receptionist sees them: its own account on each. */
function platformsOf() {
  return { slack: new FakeSlackHarness(), telegram: new FakeTelegram(), discord: new FakeDiscordHarness() };
}
type Platforms = ReturnType<typeof platformsOf>;

export interface AgentPeer {
  id: string;
  token: string;
}

export async function channelsInstall() {
  const bySlug = new Map<string, Platforms>();
  const platforms = (name: string = SLUG): Platforms => {
    const known = bySlug.get(name) ?? platformsOf();
    bySlug.set(name, known);
    return known;
  };
  /** The shipped descriptor, with the transport of the receptionist it is created for. */
  const over = (make: (p?: Platforms) => AdapterDescriptor<string>): AdapterDescriptor<string> => ({
    ...make(),
    create: (scope: Scope, ...rest: [unknown]) => make(platforms(scope.id)).create(scope, ...rest),
  });
  const p = await livePhone({
    channelsPollMs: 100,
    adapters: [
      over((on) => slackChannelDescriptor(on === undefined ? {} : { transport: on.slack.transport }) as never),
      over((on) => telegramChannelDescriptor(on === undefined ? {} : { transport: on.telegram.transport }) as never),
      over((on) => discordChannelDescriptor(on === undefined ? {} : { transport: on.discord.transport }) as never),
    ],
  });
  const { h } = p;
  const events: (ConversationEvent & { receptionist: string })[] = [];
  for (const name of [SLUG, OTHER_SLUG]) {
    h.started[0]?.events.bus.subscribe({ scopeId: name }, (e) => void events.push({ ...e, receptionist: name }));
  }

  const must = async (argv: string[], as = personFor('')) => {
    const run = await h.run(argv, as);
    if (run.err !== '' || run.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${run.err}`);
    return run;
  };
  /** The channels as the running service has them, which follows the settings a moment later. */
  const applied = (name: string) =>
    h.started
      .at(-1)
      ?.channels()
      .find((one) => one.slug === name)?.channels ?? [];
  const listed = async (name: string = SLUG) => {
    const { body } = await p.api('channels.list', { slug: name });
    return body.data.channels as { adapter: string; state: string; audience: string; kind: string }[];
  };

  /** What the platform showed in the account's direct message, oldest first. */
  const received = (who: Account, name: string = SLUG): string[] => {
    const { slack, telegram, discord } = platforms(name);
    if (who.platform === SLACK) return slack.posts.filter((x) => x.channel === `D0${who.id}`).map((x) => x.text);
    if (who.platform === TELEGRAM) return telegram.delivered(who.id);
    return discord.deliveredIn(`9${who.id}`);
  };
  const post = async (who: Account, text: string, name: string = SLUG): Promise<void> => {
    const { slack, telegram, discord } = platforms(name);
    if (who.platform === SLACK) {
      await slack.sendMessage({ channel: `D0${who.id}`, user: who.id, text });
    } else if (who.platform === TELEGRAM) {
      await telegram.say({ id: Number(who.id), ...(who.displayName ? { first_name: who.displayName } : {}) }, text);
    } else {
      const displayName = who.displayName === undefined ? {} : { displayName: who.displayName };
      await discord.sendMessage({ channelId: `9${who.id}`, channelType: 'dm', userId: who.id, text, ...displayName });
    }
  };

  const endpoint = async (name: string = SLUG): Promise<string> => {
    const card = (await p.api('a2a.peers.list', { slug: name })).body.data.card as string;
    return `${p.publicUrl}${new URL(card).pathname.replace(/agent-card$/, 'a2a')}`;
  };
  const rpc = async (token: string | undefined, method: string, params: unknown, name: string = SLUG): Promise<Rpc> => {
    const answer = await fetch(await endpoint(name), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const raw = await answer.text();
    return { status: answer.status, raw, body: raw === '' ? undefined : JSON.parse(raw) };
  };

  return {
    ...p,
    events,
    platforms,
    must,
    listed,
    received,
    post,
    endpoint,
    rpc,
    /** The public address of a route as the service binds it, without the card's address outside. */
    local: (url: string) => `${p.publicUrl}${new URL(url).pathname}`,
    async connect(adapter: string, name: string = SLUG) {
      await must(['channels', 'connect', name, adapter], personFor(adapter));
      await until(async () => applied(name).some((one) => one.id === adapter && one.state === 'running'));
    },
    async serveGuests(adapter: string, name: string = SLUG) {
      await must(['channels', 'audience', name, adapter, 'guests']);
      await until(async () => applied(name).some((one) => one.id === adapter && one.audience === 'guests'));
    },
    /** Writes on the platform and waits for the answer to it. */
    async write(who: Account, text: string, name: string = SLUG): Promise<string> {
      const before = received(who, name).length;
      await post(who, text, name);
      await until(async () => received(who, name).length > before);
      return received(who, name).at(-1) as string;
    },
    /** A peer with a token, made as a person makes it at the terminal. */
    async peer(label = 'Example agent', name: string = SLUG): Promise<AgentPeer> {
      await must(['a2a', 'peers', 'add', name, label]);
      const { body } = await p.api('a2a.peers.list', { slug: name });
      const id = (body.data.peers as { id: string; state: string }[]).find((x) => x.state === 'waiting')?.id as string;
      const made = await must(['a2a', 'peers', 'token', name, id]);
      const token = /^ {4}([A-Za-z0-9_-]{43})$/m.exec(made.out)?.[1];
      if (token === undefined) throw new Error('the terminal showed no token');
      return { id, token };
    },
    /** One message of the agent; the task it got back. */
    async ask(peer: AgentPeer, text: string, contextId?: string, name: string = SLUG) {
      const more = contextId === undefined ? {} : { contextId };
      const answer = await rpc(peer.token, 'message/send', { message: message(text, more) }, name);
      if (answer.body?.error !== undefined) throw new Error(JSON.stringify(answer.body.error));
      const task = answer.body.result;
      return { contextId: task.contextId as string, said: textsOf(task).join(' '), task };
    },
    /** Every public route of the install. */
    async bindings(): Promise<{ receptionist: string; adapterId: string; routeId: string }[]> {
      const system = await openSystemStore(h.home);
      try {
        const rows = [];
        for (const name of [SLUG, OTHER_SLUG]) {
          const id = (await system.getReceptionist(toSlug(name)))?.id as string;
          for (const { adapterId, routeId } of await system.listRouteBindings(id)) {
            rows.push({ receptionist: name as string, adapterId, routeId });
          }
        }
        return rows;
      } finally {
        await system.close();
      }
    },
    links: (name: string = SLUG) => readReceptionistFile(h.home, toSlug(name), listContactLinks),
    calls: async (name: string = SLUG) =>
      (await p.api('calls.list', { slug: name, limit: 100 })).body.data.calls as {
        id: string;
        channel_id: string;
        outcome: { kind: string };
      }[],
    /** The contact a live session runs as. */
    contactOf: (sessionId: string): string | undefined =>
      events.flatMap((e) => (e.sessionId === sessionId && e.type === 'session.started' ? [e.data.contactId] : []))[0],
    /** The one live session on a channel. */
    async liveOn(channel: string, name: string = SLUG): Promise<string> {
      const on = (await p.live(name)).filter((row) => row.channel.id === channel);
      expect(on, channel).toHaveLength(1);
      return on[0]?.session_id as string;
    },
  };
}

export type ChannelsInstall = Awaited<ReturnType<typeof channelsInstall>>;
