// Shared test helpers for `channel.slack` acceptance tests (zero network).
import { type Scope, Secret } from '@cardea/conversation';
import type { ConversationHost, LiveConversation } from '../../../../src/contracts/index.js';
import type { ConversationEvent } from '../../../../src/events/index.js';

export function memoryScope(scopeId: string, initial: Record<string, string>): Scope {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    scopeId,
    dataDir: `/tmp/unused-${scopeId}`,
    secrets: {
      async get(name: string) {
        const v = store.get(name);
        return v === undefined ? undefined : Secret.of(v);
      },
      async set(name: string, value: Secret) {
        store.set(name, value.reveal());
      },
      async delete(name: string) {
        store.delete(name);
      },
      async has(name: string) {
        return store.has(name);
      },
    },
    storage: {
      async get() {
        return undefined;
      },
      async set() {},
      async delete() {},
      async list() {
        return [];
      },
    },
  } as unknown as Scope;
}

export interface RecordedSession {
  sessionId: string;
  contactId: string;
  assurance: string;
  channelSessionRef: string;
  turns: string[];
  finished?: string;
}

export function scriptedHost(
  opts: {
    replies?: string[];
    onTurn?: (text: string, turnIndex: number) => { reply: string; finish?: boolean };
    events?: ConversationEvent[];
    channelId?: string;
  } = {},
): { host: ConversationHost; sessions: RecordedSession[]; liveSessions: Map<string, LiveConversation> } {
  const sessions: RecordedSession[] = [];
  const liveSessions = new Map<string, LiveConversation>();
  let seq = 0;

  const host: ConversationHost = {
    async begin(init) {
      seq += 1;
      const sessionId = `sess_${seq}`;
      const rec: RecordedSession = {
        sessionId,
        contactId: init.contact.contactId,
        assurance: init.contact.assurance,
        channelSessionRef: init.channelSessionRef,
        turns: [],
      };
      sessions.push(rec);
      const ac = new AbortController();
      let outcomeValue: { kind: 'message_taken'; reason: string } | undefined;
      let turnIndex = 0;

      const live: LiveConversation = {
        sessionId,
        signal: ac.signal,
        handler: async function* (turn) {
          const text = turn.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
          rec.turns.push(text);
          const idx = turnIndex;
          turnIndex += 1;
          const custom = opts.onTurn?.(text, idx);
          const replyText = custom?.reply ?? opts.replies?.[idx] ?? `Ack ${idx + 1}`;
          yield { type: 'reply', reply: { parts: [{ type: 'text', text: replyText }] } } as never;
          if (custom?.finish) {
            outcomeValue = { kind: 'message_taken', reason: 'message left' };
            yield { type: 'end', reason: 'outcome' } as never;
          }
        },
        tick: () => undefined,
        outcome: () => outcomeValue as ReturnType<LiveConversation['outcome']>,
        async finish(how) {
          rec.finished = how.by;
          ac.abort();
          return {
            kind: outcomeValue ? 'message_taken' : 'ended',
            sessionId,
            channelId: opts.channelId ?? 'channel.slack',
          } as unknown as Awaited<ReturnType<LiveConversation['finish']>>;
        },
      };
      liveSessions.set(sessionId, live);
      return live;
    },
  };

  return { host, sessions, liveSessions };
}

export async function flushTicks(n = 30): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await new Promise<void>((r) => setImmediate(r));
  }
}
