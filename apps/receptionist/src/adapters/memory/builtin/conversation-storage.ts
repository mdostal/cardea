// SQLite implementation of `ConversationStorage` for `memory.builtin` (M6-01).
// Stores each indexed conversation in `memory_conversations` and its full-text
// index in `memory_conversations_fts`. Every search filters by `contact_id` in
// SQL, quotes every query token so FTS5 syntax is matched as plain words, and
// optimizes the FTS5 index on removal/forget so erased words leave no trace.
import {
  type ConversationRecordInput,
  type ConversationStorage,
  conversationTexts,
  type RecallOptions,
  type RecallPassage,
} from '@cardea/conversation/public';
import type { SqlStore } from './graph-storage.js';

const DEFAULT_RECALL_LIMIT = 5;
const MAX_RECALL_LIMIT = 20;

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'hello',
  'her',
  'here',
  'hey',
  'hi',
  'him',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'just',
  'like',
  'me',
  'my',
  'no',
  'not',
  'of',
  'ok',
  'okay',
  'on',
  'or',
  'our',
  'out',
  'please',
  'she',
  'should',
  'so',
  'some',
  'sure',
  'than',
  'thank',
  'thanks',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'to',
  'too',
  'up',
  'us',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'will',
  'with',
  'would',
  'yeah',
  'yes',
  'you',
  'your',
]);

function extractTokens(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function dayOf(startedAt: string): string {
  const trimmed = startedAt.trim();
  const match = /^\d{4}-\d{2}-\d{2}/.exec(trimmed);
  return match !== null ? match[0] : trimmed.slice(0, 10);
}

/**
 * Builds a safe FTS5 MATCH expression with stopwords and excluded words removed. Empty when nothing else is
 * left: it is asked on every turn, and "Yes, please." must not bring every earlier conversation along.
 */
export function buildConversationFtsQuery(query: string, excludedTokens: ReadonlySet<string> = new Set()): string {
  const tokens = extractTokens(query).filter((token) => {
    const lower = token.toLowerCase();
    return lower.length > 1 && !STOPWORDS.has(lower) && !excludedTokens.has(lower);
  });
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
}

interface DbRecallRow {
  conversation_id: string;
  day: string;
  text: string;
}

/** SQLite-backed `ConversationStorage` over an install memory database or a receptionist's migrated database. */
export function createSqliteConversationStorage(db: SqlStore, opts: { graphDb?: SqlStore } = {}): ConversationStorage {
  const graphDb = opts.graphDb ?? db;
  let secureDeleteReady = false;
  let hasSourceCol: boolean | undefined;
  const ensureSecureDelete = async (): Promise<void> => {
    if (secureDeleteReady) return;
    await db.exec('pragma secure_delete = on');
    secureDeleteReady = true;
  };
  const supportsSourceReceptionist = async (): Promise<boolean> => {
    if (hasSourceCol !== undefined) return hasSourceCol;
    const cols = await db.all<{ name: string }>('pragma table_info(memory_conversations)');
    hasSourceCol = cols.some((col) => col.name === 'source_receptionist_id');
    return hasSourceCol;
  };

  const callerNameTokens = async (contactId: string): Promise<Set<string>> => {
    const tokens = new Set<string>();
    const hasKg = await graphDb.get("select 1 as found from sqlite_master where type = 'table' and name = 'kg_nodes'");
    if (hasKg === undefined) return tokens;
    const rows = await graphDb.all<{ title: string }>(
      "select title from kg_nodes where kind = 'person' and contact_id = ?",
      [contactId],
    );
    for (const row of rows) {
      for (const token of extractTokens(row.title)) tokens.add(token.toLowerCase());
    }
    return tokens;
  };

  return {
    async putConversation(contactId: string, input: ConversationRecordInput): Promise<void> {
      await ensureSecureDelete();
      const day = dayOf(input.startedAt);
      const { text, spoken } = conversationTexts(input.turns);
      const now = new Date().toISOString();
      const withSource = await supportsSourceReceptionist();

      await db.transaction(async (tx) => {
        if (withSource) {
          await tx.run(
            `insert into memory_conversations (conversation_id, contact_id, source_receptionist_id, day, started_at, channel, text, indexed_at)
             values (?, ?, ?, ?, ?, ?, ?, ?)
             on conflict (conversation_id) do update set
               contact_id = excluded.contact_id,
               source_receptionist_id = excluded.source_receptionist_id,
               day = excluded.day,
               started_at = excluded.started_at,
               channel = excluded.channel,
               text = excluded.text,
               indexed_at = excluded.indexed_at`,
            [
              input.conversationId,
              contactId,
              input.sourceReceptionistId ?? '',
              day,
              input.startedAt,
              input.channel,
              text,
              now,
            ],
          );
        } else {
          await tx.run(
            `insert into memory_conversations (conversation_id, contact_id, day, started_at, channel, text, indexed_at)
             values (?, ?, ?, ?, ?, ?, ?)
             on conflict (conversation_id) do update set
               contact_id = excluded.contact_id,
               day = excluded.day,
               started_at = excluded.started_at,
               channel = excluded.channel,
               text = excluded.text,
               indexed_at = excluded.indexed_at`,
            [input.conversationId, contactId, day, input.startedAt, input.channel, text, now],
          );
        }
        await tx.run('delete from memory_conversations_fts where conversation_id = ?', [input.conversationId]);
        if (spoken.length > 0) {
          await tx.run(
            'insert into memory_conversations_fts (conversation_id, contact_id, day, body) values (?, ?, ?, ?)',
            [input.conversationId, contactId, day, spoken],
          );
        }
      });
    },

    async recall(contactId: string, query: string, recallOpts: RecallOptions = {}): Promise<readonly RecallPassage[]> {
      const limit = Math.min(Math.max(0, Math.trunc(recallOpts.limit ?? DEFAULT_RECALL_LIMIT)), MAX_RECALL_LIMIT);
      if (limit === 0) return Object.freeze([]);
      const excluded = await callerNameTokens(contactId);
      const match = buildConversationFtsQuery(query, excluded);
      if (match.length === 0) return Object.freeze([]);

      const params: unknown[] = [contactId, match];
      let excludeClause = '';
      if (recallOpts.excludeConversation !== undefined) {
        excludeClause = 'and f.conversation_id != ?';
        params.push(recallOpts.excludeConversation);
      }
      let sourceClause = '';
      if (recallOpts.sourceReceptionistId !== undefined && (await supportsSourceReceptionist())) {
        sourceClause = 'and c.source_receptionist_id = ?';
        params.push(recallOpts.sourceReceptionistId);
      }
      params.push(limit);

      const rows = await db.all<DbRecallRow>(
        `select c.conversation_id, c.day, c.text
         from memory_conversations_fts f
         join memory_conversations c on c.conversation_id = f.conversation_id and c.contact_id = f.contact_id
         where f.contact_id = ?
           and memory_conversations_fts match ?
           ${excludeClause}
           ${sourceClause}
         order by bm25(memory_conversations_fts), c.day desc
         limit ?`,
        params,
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            conversationId: row.conversation_id,
            day: row.day,
            text: row.text,
          }),
        ),
      );
    },

    async removeConversation(conversationId: string): Promise<boolean> {
      await ensureSecureDelete();
      return db.transaction(async (tx) => {
        const res = await tx.run('delete from memory_conversations where conversation_id = ?', [conversationId]);
        await tx.run('delete from memory_conversations_fts where conversation_id = ?', [conversationId]);
        await tx.run("insert into memory_conversations_fts(memory_conversations_fts) values('optimize')");
        return res.changes > 0;
      });
    },

    async forgetConversations(contactId: string): Promise<number> {
      await ensureSecureDelete();
      return db.transaction(async (tx) => {
        const res = await tx.run('delete from memory_conversations where contact_id = ?', [contactId]);
        await tx.run('delete from memory_conversations_fts where contact_id = ?', [contactId]);
        await tx.run("insert into memory_conversations_fts(memory_conversations_fts) values('optimize')");
        return res.changes;
      });
    },
  };
}
