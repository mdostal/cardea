// The setup chat as stored (PANT-3394): in the registry, because there is no receptionist yet to keep it. One is
// open at a time. Every change reads the row and writes it in one transaction, so a hand edit made while the
// model is answering is not lost.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import { emptyDraft, type SetupDraft } from './draft.js';

/** The most lines one chat holds, both sides together. */
export const CHAT_LINES_MAX = 400;

export interface ChatLine {
  who: 'you' | 'assistant';
  text: string;
}

/** What Create did with one assistant or role of the draft. */
export interface MadeItem {
  slug: string;
  /** The approval it waits for; the same one is asked for again once it has run out. */
  approval?: string;
  /** The browser session that asked for it, which then reaches the receptionist. */
  by?: string;
}

export interface SetupChat {
  id: string;
  state: 'open' | 'done' | 'dropped';
  draft: SetupDraft;
  lines: ChatLine[];
  made: Record<string, MadeItem>;
  /** They stepped away: nothing is asked until they write again. */
  waiting: boolean;
}

interface Row {
  id: string;
  state: SetupChat['state'];
  draft_json: string;
  lines_json: string;
  made_json: string;
  waiting: number;
}

const chatOf = (row: Row): SetupChat => ({
  id: row.id,
  state: row.state,
  draft: { ...emptyDraft(), ...(JSON.parse(row.draft_json) as Partial<SetupDraft>) },
  lines: JSON.parse(row.lines_json) as ChatLine[],
  made: JSON.parse(row.made_json) as SetupChat['made'],
  waiting: row.waiting === 1,
});

async function withRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

export const hasRegistry = (home: HomePath): boolean => existsSync(join(home, INSTANCE_DB));

const now = (): string => new Date().toISOString();

const one = async (store: Store, id: string): Promise<SetupChat | undefined> => {
  const row = await store.get<Row>('select * from setup_chats where id = ?', [id]);
  return row === undefined ? undefined : chatOf(row);
};

export const readChat = (home: HomePath, id: string): Promise<SetupChat | undefined> =>
  withRegistry(home, (store) => one(store, id));

export const openChat = (home: HomePath): Promise<SetupChat | undefined> =>
  withRegistry(home, async (store) => {
    const row = await store.get<Row>("select * from setup_chats where state = 'open'");
    return row === undefined ? undefined : chatOf(row);
  });

/** Starts a chat; `fresh` leaves the open one behind. Without it the open one is returned as it is. */
export function beginChat(home: HomePath, fresh: boolean): Promise<{ chat: SetupChat; resumed: boolean }> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const row = await tx.get<Row>("select * from setup_chats where state = 'open'");
      if (row !== undefined && !fresh) return { chat: chatOf(row), resumed: true };
      if (row !== undefined) {
        await tx.run("update setup_chats set state = 'dropped', updated_at = ? where id = ?", [now(), row.id]);
      }
      const id = `setup-${randomBytes(9).toString('hex')}`;
      await tx.run(
        `insert into setup_chats (id, state, draft_json, lines_json, created_at, updated_at)
         values (?, 'open', ?, '[]', ?, ?)`,
        [id, JSON.stringify(emptyDraft()), now(), now()],
      );
      return { chat: (await one(tx, id)) as SetupChat, resumed: false };
    }),
  );
}

/** Reads the chat, lets `fn` change it and stores it, in one transaction; undefined when there is none. */
export function updateChat(home: HomePath, id: string, fn: (chat: SetupChat) => void): Promise<SetupChat | undefined> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const chat = await one(tx, id);
      if (chat === undefined) return undefined;
      fn(chat);
      await tx.run(
        `update setup_chats set state = ?, draft_json = ?, lines_json = ?, made_json = ?, waiting = ?, updated_at = ?
          where id = ?`,
        [
          chat.state,
          JSON.stringify(chat.draft),
          JSON.stringify(chat.lines),
          JSON.stringify(chat.made),
          chat.waiting ? 1 : 0,
          now(),
          id,
        ],
      );
      return chat;
    }),
  );
}
