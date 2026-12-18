// Shared fakes of the dispatch tests (PANT-2939): a receptionist whose stored settings hold a Gmail
// connection in a given mode, a mail composer that holds drafts as the Gmail channel does and sends
// nothing, a webhook receiver that records what it was sent, and an invented list. No network.
import { randomUUID } from 'node:crypto';
import type { Autonomy } from '../../src/channels/autonomy.js';
import type { MailComposer } from '../../src/dispatch/drivers.js';
import type { DispatchList } from '../../src/dispatch/types.js';
import type { HomePath } from '../../src/home/resolve.js';
import { holdReply } from '../../src/replies/store.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { slug } from '../store/fixtures.js';
import { settings as gmailSettings } from '../support/fake-gmail.js';

export const SLUG = 'studio';

/** One connection to store, as the operator would have set it. */
export interface ConnectionSpec {
  id?: string;
  account?: string;
  audience?: 'guests' | 'operator_only';
  autonomy?: Autonomy;
}

/** Stores the receptionist's connections and whether it may respond, as `settings set` would leave them. */
export async function storeConnections(
  store: Store,
  connections: readonly ConnectionSpec[],
  responding = true,
): Promise<void> {
  const { document } = await readSettings(store);
  const next = {
    ...document,
    level: responding ? 'responding' : document.level,
    response_rules: { ...document.response_rules, may_respond: responding },
    channels: connections.map((c) => ({
      id: c.id ?? 'channel.gmail',
      ...(c.account === undefined ? {} : { account: c.account }),
      settings: { ...gmailSettings },
      audience: c.audience ?? 'guests',
      ...(c.autonomy === undefined ? {} : { autonomy: c.autonomy }),
    })),
  };
  await store.run(
    `insert into settings (singleton, document, updated_at) values (1, ?, ?)
     on conflict (singleton) do update set document = excluded.document, updated_at = excluded.updated_at`,
    [JSON.stringify(next), new Date().toISOString()],
  );
}

export async function withStore<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug(SLUG));
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}

export interface ComposedMail {
  connection: string;
  to: string;
  subject: string;
  text: string;
  thread: string | undefined;
  replyId: string;
}

/**
 * A mail composer over the receptionist's own store: it holds one reply per mail, as the Gmail channel's
 * mailbox does, and records it. It has no way to send, which is the point: a dispatch prepares only.
 */
export function fakeComposer(home: HomePath, connections = ['channel.gmail'], delayMs = 0) {
  const composed: ComposedMail[] = [];
  const composer: MailComposer = {
    has: (_slug, connection) => connections.includes(connection),
    async compose(_slug, connection, message) {
      if (!connections.includes(connection)) throw new Error('not connected');
      // Slow enough that a second worker, started meanwhile, reads the person still waiting.
      if (delayMs > 0) await new Promise((done) => setTimeout(done, delayMs));
      const thread = message.thread ?? `thr-${composed.length + 1}-${randomUUID().slice(0, 4)}`;
      const reply = await withStore(home, async (store) => {
        const held = await holdReply(store, {
          sessionId: message.sessionId,
          channelId: connection,
          threadId: thread,
          inReplyTo: `dispatch:${message.sessionId}`,
          contactId: message.contactId,
          draftText: message.text,
          expireDays: 7,
        });
        if (!held.ok) throw new Error(held.reason);
        return held.reply;
      });
      composed.push({
        connection,
        to: message.to,
        subject: message.subject,
        text: message.text,
        thread: message.thread,
        replyId: reply.id,
      });
      return { thread, replyId: reply.id };
    },
  };
  return { composer, composed };
}

/** A webhook receiver: what it was sent, and what it answers. */
export function fakeWebhook(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const state = { status };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: String(init?.body ?? ''),
    });
    return new Response(null, { status: state.status });
  }) as typeof globalThis.fetch;
  return { fetch, calls, state };
}

/** An invented list: three people at invented firms. */
export function sampleList(overrides: Partial<DispatchList> = {}): DispatchList {
  return {
    source: 'pipeline',
    list_ref: 'list-1',
    channel: 'email',
    reason: 'Follow up on the proposal sent last week',
    subject: 'Following up on our proposal',
    wording: 'Hello {name}, I am following up on the proposal we sent. Is there a good time to talk this week?',
    context: [{ key: 'stage', value: 'proposal sent' }],
    people: [
      { ref: 'p1', name: 'Quinn Harper', address: 'quinn@northbridge-partners.example' },
      { ref: 'p2', name: 'Ari Moreno', address: 'ari@hireventure.example' },
      { ref: 'p3', name: 'Sam Okafor', address: 'sam@lindenworks.example' },
    ],
    ...overrides,
  };
}
