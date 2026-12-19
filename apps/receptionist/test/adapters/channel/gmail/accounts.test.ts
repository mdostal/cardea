// PANT-2937: two Gmail accounts on one receptionist. Each is its own connection, keyed by adapter
// and account label, with its own grant: a message that lands in each becomes a session on its own
// connection within one poll interval, and neither account's grant is used for the other's mailbox.
import { type AdapterDescriptor, type Scope, Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { createGmail, gmailDescriptor } from '../../../../src/adapters/channel/gmail/descriptor.js';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import { GMAIL, GMAIL_GRANT } from '../../../../src/adapters/channel/gmail/settings.js';
import type { ChannelContext } from '../../../../src/channels/kind.js';
import type { ConversationHost, LiveConversation } from '../../../../src/contracts/channel.js';
import { createChannelsServices } from '../../../../src/core/channels-services.js';
import { createConnectedChannels } from '../../../../src/core/connected-channels.js';
import { createEventBus } from '../../../../src/events/bus.js';
import type { ConversationEvent } from '../../../../src/events/types.js';
import { textLimitsOf } from '../../../../src/settings/schema.js';
import { receptionistSettings } from '../../../../src/settings/service.js';
import { CLI, settingsHome } from '../../../settings/helpers.js';
import { slug } from '../../../store/fixtures.js';
import { incoming, settings } from '../../../support/fake-gmail.js';

/** Two mailboxes, each reachable only with the access token its own grant buys. */
function mailboxes() {
  const boxes: Record<string, { address: string; messages: Message[] }> = {
    'grant-default': { address: 'operator@example.com', messages: [] },
    'grant-work': { address: 'work@example.com', messages: [] },
  };
  const refreshed: string[] = [];
  const used: { token: string; path: string }[] = [];
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'oauth2.googleapis.com') {
      const refresh = new URLSearchParams(String(init?.body)).get('refresh_token') ?? '';
      refreshed.push(refresh);
      return Response.json({ access_token: `access-${refresh}`, expires_in: 3600 });
    }
    const token = String(new Headers(init?.headers).get('authorization')).replace(/^Bearer access-/, '');
    const path = url.pathname.split('/me/')[1] ?? '';
    used.push({ token, path });
    const box = boxes[token];
    if (box === undefined) return new Response(null, { status: 401 });
    const refs = box.messages.map(({ id, threadId }) => ({ id, threadId }));
    if (path === 'profile') return Response.json({ emailAddress: box.address, historyId: '10' });
    if (path === 'messages') return Response.json({ messages: refs });
    if (path === 'history')
      return Response.json({ historyId: '11', history: [{ messagesAdded: refs.map((message) => ({ message })) }] });
    if (path.startsWith('threads/')) {
      const thread = box.messages.filter((m) => m.threadId === path.slice('threads/'.length));
      return thread.length === 0 ? new Response(null, { status: 404 }) : Response.json({ messages: thread });
    }
    throw new Error(`Unexpected Gmail path ${path}`);
  };
  return { boxes, refreshed, used, fetchImpl };
}

/** A conversation host that keeps what each session heard and never calls a model. */
function quietHost() {
  const sessions: { ref: string; heard: string[] }[] = [];
  const host: ConversationHost = {
    async begin(init) {
      const session = { ref: init.channelSessionRef, heard: [] as string[] };
      sessions.push(session);
      const ended = new AbortController();
      const live: LiveConversation = {
        sessionId: `s${sessions.length}`,
        signal: ended.signal,
        // biome-ignore lint/correctness/useYield: a session that is only observed never answers.
        async *handler() {
          throw new Error('no model turn while observing');
        },
        tick: () => undefined,
        outcome: () => undefined,
        async finish() {
          ended.abort();
          return { kind: 'ended', why: 'caller_hung_up' } as never;
        },
        noteExchange(line) {
          if ('party' in line)
            session.heard.push(line.party.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
          return undefined;
        },
      };
      return live;
    },
  };
  return { host, sessions };
}

it('PANT-2937 given two Gmail accounts, a message in each becomes a session on its own connection within one poll interval, each with its own grant', async ({
  onTestFinished,
}) => {
  const h = await settingsHome();
  const fake = mailboxes();
  // The operator connects the first account, then a second one with --account work.
  const grants = ['grant-default', 'grant-work'];
  const service = createChannelsServices({
    registry: h.mechanism.registry,
    settings: h.service,
    open: (home) => h.mechanism.open(home),
    gmailGrant: async () => Secret.of(grants.shift() ?? 'none'),
  });
  const connect = (account?: string) =>
    service.connect(
      h.home,
      {
        slug: slug('studio'),
        adapter: GMAIL,
        ...(account === undefined ? {} : { account }),
        settings,
        secrets: new Map([['CLIENT_SECRET', Secret.of(`client-secret-${account ?? 'first'}`)]]),
      },
      { ...CLI, confirmedVia: 'prompt' },
    );
  expect(await connect()).toMatchObject({ ok: true, changed: true });
  expect(await connect('work')).toMatchObject({
    ok: true,
    changed: true,
    lines: ['channel.gmail:work connected to studio for the operator only.'],
  });
  // The same account twice is refused; a bad label is refused before anything is stored.
  expect(await connect('work')).toMatchObject({ ok: false });
  expect(await connect('Work Inbox')).toMatchObject({ ok: false });
  const stored = await receptionistSettings(h.home, slug('studio'));
  if (!stored.ok) throw new Error(stored.reason);
  expect(stored.settings.document.channels?.map(({ id, account, audience }) => ({ id, account, audience }))).toEqual([
    { id: GMAIL, account: undefined, audience: 'operator_only' },
    { id: GMAIL, account: 'work', audience: 'operator_only' },
  ]);

  // Each grant sits under its own name in the receptionist's secrets, never in its settings.
  const runtime = h.mechanism.open(h.home);
  onTestFinished(() => runtime.close());
  const plain = runtime.access.secretsFor('studio', gmailDescriptor);
  expect((await plain.get(GMAIL_GRANT))?.reveal()).toBe('grant-default');
  const work = runtime.access.secretsFor('studio', {
    ...gmailDescriptor,
    secrets: [{ name: 'GMAIL_GRANT_WORK', purpose: 'test', required: true, receptionistOnly: true }],
  });
  expect((await work.get('GMAIL_GRANT_WORK'))?.reveal()).toBe('grant-work');
  expect(JSON.stringify(stored)).not.toContain('grant-');

  // A message lands in each mailbox.
  const a = incoming('Hello from the first inbox', 'ma');
  a.threadId = 'threadA';
  const b = incoming('Hello from the work inbox', 'mb');
  b.threadId = 'threadB';
  b.payload.headers = b.payload.headers?.map((x) =>
    x.name === 'From' ? { ...x, value: 'Colleague <colleague@hireventure.example>' } : x,
  );
  fake.boxes['grant-default']?.messages.push(a);
  fake.boxes['grant-work']?.messages.push(b);

  // The running channels: the real connected channels over the receptionist's own scopes, with the
  // Gmail adapter pointed at the fake mailboxes and one poll each.
  const polled = new Map<string, () => void>();
  const firstPolls = [GMAIL, `${GMAIL}:work`].map((key) => new Promise<void>((resolve) => polled.set(key, resolve)));
  const fakeGmailDescriptor: AdapterDescriptor<'channel'> = {
    ...gmailDescriptor,
    create: ((scope: Scope, raw: unknown, ctx: ChannelContext) =>
      createGmail(scope, raw, ctx, { fetchImpl: fake.fetchImpl }, (signal) => {
        polled.get(ctx.events?.channelId ?? '')?.();
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      })) as AdapterDescriptor<'channel'>['create'],
  };
  const registry = {
    get: (id: string) => (id === GMAIL ? fakeGmailDescriptor : h.mechanism.registry.get(id)),
  } as typeof h.mechanism.registry;
  const bus = createEventBus({ clock: { now: () => Date.now() } });
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => void events.push(event));
  const hosts = new Map<string, ReturnType<typeof quietHost>>();
  const connected = createConnectedChannels({
    slug: 'studio',
    registry,
    runtime: () => runtime,
    async read() {
      const now = await receptionistSettings(h.home, slug('studio'));
      if (!now.ok) throw new Error(now.reason);
      return { channels: now.settings.document.channels ?? [], text: textLimitsOf(now.settings.document) };
    },
    scopeFor: (adapter) => runtime.access.scopeFor('studio', adapter),
    host: async (entry) => {
      const quiet = quietHost();
      hosts.set(entry.account ?? 'default', quiet);
      return { host: quiet.host, close: async () => {} };
    },
    salt: async () => 'salt-gmail-accounts-0001',
    bus,
    stopWaitMs: 1_000,
  });
  onTestFinished(() => connected.close());
  await connected.sync();
  // Within one poll interval: both connections have finished their first poll.
  await Promise.all(firstPolls);
  expect(connected.list().map(({ id, state }) => ({ id, state }))).toEqual([
    { id: GMAIL, state: 'running' },
    { id: `${GMAIL}:work`, state: 'running' },
  ]);
  expect(hosts.get('default')?.sessions.map((s) => s.heard)).toEqual([['Hello from the first inbox']]);
  expect(hosts.get('work')?.sessions.map((s) => s.heard)).toEqual([['Hello from the work inbox']]);
  // Observed (both start for the operator only), each note on its own connection.
  expect(events.filter((e) => e.type === 'channel.note').map((e) => ({ channel: e.channel.id, data: e.data }))).toEqual(
    expect.arrayContaining([
      { channel: GMAIL, data: { note: 'observed', why: 'observe_only' } },
      { channel: `${GMAIL}:work`, data: { note: 'observed', why: 'observe_only' } },
    ]),
  );
  // Each grant was used once, by its own connection, and only for its own mailbox.
  expect([...fake.refreshed].sort()).toEqual(['grant-default', 'grant-work']);
  expect(fake.used.filter((u) => u.path === 'threads/threadA').map((u) => u.token)).toEqual(
    expect.arrayContaining(['grant-default']),
  );
  expect(new Set(fake.used.filter((u) => u.path === 'threads/threadA').map((u) => u.token))).toEqual(
    new Set(['grant-default']),
  );
  expect(new Set(fake.used.filter((u) => u.path === 'threads/threadB').map((u) => u.token))).toEqual(
    new Set(['grant-work']),
  );

  // Disconnecting the work account removes only its own secrets.
  expect(
    await service.disconnect(
      h.home,
      { slug: slug('studio'), adapter: GMAIL, account: 'work' },
      { ...CLI, confirmedVia: 'prompt' },
    ),
  ).toMatchObject({ ok: true, changed: true });
  expect(await work.get('GMAIL_GRANT_WORK')).toBeUndefined();
  expect((await plain.get(GMAIL_GRANT))?.reveal()).toBe('grant-default');
});

it('allows eight labelled Gmail connections and refuses a ninth', async () => {
  const h = await settingsHome();
  const service = createChannelsServices({
    registry: h.mechanism.registry,
    settings: h.service,
    open: (home) => h.mechanism.open(home),
    gmailGrant: async () => Secret.of('fixture-grant'),
  });
  for (let i = 1; i <= 9; i++) {
    const result = await service.connect(
      h.home,
      {
        slug: slug('studio'),
        adapter: GMAIL,
        account: `desk${i}`,
        settings,
        secrets: new Map([['CLIENT_SECRET', Secret.of('fixture-secret')]]),
      },
      { ...CLI, confirmedVia: 'prompt' },
    );
    expect(result.ok).toBe(i <= 8);
  }
  const stored = await receptionistSettings(h.home, slug('studio'));
  if (!stored.ok) throw new Error(stored.reason);
  expect(stored.settings.document.channels).toHaveLength(8);
});
