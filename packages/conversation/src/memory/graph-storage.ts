// The `GraphStorage` port and its in-memory implementation for tests and the
// engine's own suite. Keeping storage behind this port keeps `@cardea/conversation`
// free of SQLite (D22, M5.8).
import type {
  ConversationRecordInput,
  ConversationTurnInput,
  KnowledgeKeyKind,
  KnowledgePropValue,
  MemoryProvenance,
  MemoryVisibility,
  RecallOptions,
  RecallPassage,
} from './contract.js';
import type { PublicKnowledgeReader } from './public-entry.js';

/** Normalises a lookup key value by kind so different spellings match identically (M5.6). */
export function normaliseKey(kind: KnowledgeKeyKind, value: string): string {
  switch (kind) {
    case 'email':
      return value.trim().toLowerCase();
    case 'phone': {
      const digits = value.replace(/\D/g, '');
      return digits.length > 0 ? `+${digits}` : '';
    }
    case 'domain':
      return value.trim().toLowerCase().replace(/\.+$/, '');
    case 'name':
      return value.trim().replace(/\s+/g, ' ').toLowerCase();
    default:
      throw new TypeError(`unknown key kind: ${String(kind)}`);
  }
}

export type TextIndexName = 'all' | 'public';

export interface StoredNodeRow {
  id: string;
  kind: string;
  title: string;
  body?: string;
  props: Record<string, KnowledgePropValue>;
  visibility?: unknown;
  provenance?: unknown;
  contactId?: string;
  created_at: string;
  updated_at: string;
}

export interface StoredKeyRow {
  nodeId: string;
  kind: KnowledgeKeyKind;
  value: string;
  normalised: string;
}

export interface StoredEdgeRow {
  from: string;
  to: string;
  rel: string;
  valid_from?: string;
  valid_to?: string;
  visibility: MemoryVisibility;
  provenance: MemoryProvenance;
}

export interface TextSearchHit {
  readonly id: string;
  readonly score: number;
  readonly snippet?: string;
}

/** Storage port for the built-in memory adapter's knowledge graph and two separate text indexes (`all` and `public`). */
export interface GraphStorage {
  putNode(row: StoredNodeRow): Promise<void>;
  getNode(id: string): Promise<StoredNodeRow | undefined>;
  deleteNode(id: string): Promise<boolean>;
  listNodes(opts?: { kind?: string; limit?: number; after?: string }): Promise<readonly StoredNodeRow[]>;
  allNodes(): Promise<readonly StoredNodeRow[]>;
  nodesByContact(contactId: string): Promise<readonly StoredNodeRow[]>;

  replaceKeys(nodeId: string, rows: readonly StoredKeyRow[]): Promise<number>;
  keysForNode(nodeId: string): Promise<readonly StoredKeyRow[]>;
  findNodesByKey(kind: KnowledgeKeyKind, normalised: string): Promise<readonly string[]>;
  deleteKeysForNode(nodeId: string): Promise<number>;
  allKeys(): Promise<readonly StoredKeyRow[]>;

  putEdge(row: StoredEdgeRow): Promise<void>;
  deleteEdge(from: string, to: string, rel: string): Promise<boolean>;
  edgesFrom(from: string, rel?: string): Promise<readonly StoredEdgeRow[]>;
  deleteEdgesForNode(nodeId: string): Promise<number>;
  allEdges(): Promise<readonly StoredEdgeRow[]>;
  neighbours?(id: string, opts?: { rel?: string; depth?: 1 | 2 | 3; at?: string }): Promise<readonly StoredNodeRow[]>;

  indexText(index: TextIndexName, id: string, title: string, body: string): Promise<void>;
  removeText(index: TextIndexName, id: string): Promise<void>;
  searchText(index: TextIndexName, query: string, limit: number): Promise<readonly TextSearchHit[]>;

  /**
   * Set by a storage that decides by itself, on every node write and removal, what is public. It is
   * then the only source of `public()`, and the built-in memory never writes the `public` text index.
   */
  readonly publicReader?: PublicKnowledgeReader;
}

/** An in-memory `GraphStorage` with a `rewriteRaw` hook for tamper tests. */
export interface MemoryGraphStorage extends GraphStorage {
  /** Rewrites every stored node row through a JSON round-trip, simulating on-disk tampering. */
  rewriteRaw(change: (stored: string) => string): void;
}

interface TextDoc {
  id: string;
  title: string;
  body: string;
  tokens: Set<string>;
}

function tokenise(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((token) => token.length > 0);
}

/** Creates an in-memory `GraphStorage` with two isolated text indexes (`all` and `public`). */
export function createMemoryGraphStorage(): MemoryGraphStorage {
  const nodes = new Map<string, StoredNodeRow>();
  const keys = new Map<string, StoredKeyRow[]>();
  const edges: StoredEdgeRow[] = [];
  const indexes: Record<TextIndexName, Map<string, TextDoc>> = {
    all: new Map(),
    public: new Map(),
  };

  return {
    async putNode(row) {
      nodes.set(row.id, { ...row, props: { ...row.props } });
    },
    async getNode(id) {
      const row = nodes.get(id);
      return row === undefined ? undefined : { ...row, props: { ...row.props } };
    },
    async deleteNode(id) {
      return nodes.delete(id);
    },
    async listNodes(opts = {}) {
      let rows = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id));
      if (opts.kind !== undefined) rows = rows.filter((r) => r.kind === opts.kind);
      const after = opts.after;
      if (after !== undefined) rows = rows.filter((r) => r.id > after);
      if (opts.limit !== undefined) rows = rows.slice(0, Math.max(0, opts.limit));
      return rows.map((r) => ({ ...r, props: { ...r.props } }));
    },
    async allNodes() {
      return [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)).map((r) => ({ ...r, props: { ...r.props } }));
    },
    async nodesByContact(contactId) {
      return [...nodes.values()].filter((r) => r.contactId === contactId).map((r) => ({ ...r, props: { ...r.props } }));
    },

    async replaceKeys(nodeId, rows) {
      const previous = keys.get(nodeId)?.length ?? 0;
      keys.set(
        nodeId,
        rows.map((r) => ({ ...r })),
      );
      return previous;
    },
    async keysForNode(nodeId) {
      return (keys.get(nodeId) ?? []).map((r) => ({ ...r }));
    },
    async findNodesByKey(kind, normalised) {
      if (normalised.length === 0) return [];
      const found: string[] = [];
      for (const [nodeId, list] of keys.entries()) {
        if (list.some((k) => k.kind === kind && k.normalised === normalised)) {
          found.push(nodeId);
        }
      }
      return found.sort();
    },
    async deleteKeysForNode(nodeId) {
      const count = keys.get(nodeId)?.length ?? 0;
      keys.delete(nodeId);
      return count;
    },
    async allKeys() {
      const out: StoredKeyRow[] = [];
      for (const nodeId of [...keys.keys()].sort()) {
        for (const row of keys.get(nodeId) ?? []) out.push({ ...row });
      }
      return out;
    },

    async putEdge(row) {
      const idx = edges.findIndex((e) => e.from === row.from && e.to === row.to && e.rel === row.rel);
      const copy: StoredEdgeRow = { ...row };
      if (idx >= 0) edges[idx] = copy;
      else edges.push(copy);
    },
    async deleteEdge(from, to, rel) {
      const idx = edges.findIndex((e) => e.from === from && e.to === to && e.rel === rel);
      if (idx < 0) return false;
      edges.splice(idx, 1);
      return true;
    },
    async edgesFrom(from, rel) {
      return edges.filter((e) => e.from === from && (rel === undefined || e.rel === rel)).map((e) => ({ ...e }));
    },
    async deleteEdgesForNode(nodeId) {
      let removed = 0;
      for (let i = edges.length - 1; i >= 0; i--) {
        const edge = edges[i];
        if (edge !== undefined && (edge.from === nodeId || edge.to === nodeId)) {
          edges.splice(i, 1);
          removed++;
        }
      }
      return removed;
    },
    async allEdges() {
      return edges.map((e) => ({ ...e }));
    },

    async indexText(index, id, title, body) {
      const tokens = new Set([...tokenise(title), ...tokenise(body)]);
      indexes[index].set(id, { id, title, body, tokens });
    },
    async removeText(index, id) {
      indexes[index].delete(id);
    },
    async searchText(index, query, limit) {
      const queryTokens = tokenise(query);
      if (queryTokens.length === 0 || limit <= 0) return [];
      const hits: TextSearchHit[] = [];
      for (const doc of indexes[index].values()) {
        let matched = 0;
        for (const token of queryTokens) {
          if (doc.tokens.has(token)) matched++;
        }
        if (matched > 0) {
          hits.push({
            id: doc.id,
            score: matched / queryTokens.length,
            snippet: doc.body.length > 0 ? doc.body.slice(0, 120) : doc.title,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return hits.slice(0, limit);
    },

    rewriteRaw(change) {
      for (const [id, row] of nodes.entries()) {
        const rewritten = change(JSON.stringify(row));
        try {
          const parsed = JSON.parse(rewritten) as StoredNodeRow;
          nodes.set(id, parsed);
        } catch {
          // Leave row as-is if rewritten string is not JSON.
        }
      }
    },
  };
}

/** Storage port for indexed conversations in `memory.builtin`. */
export interface ConversationStorage {
  putConversation(contactId: string, input: ConversationRecordInput): Promise<void>;
  recall(contactId: string, query: string, opts?: RecallOptions): Promise<readonly RecallPassage[]>;
  removeConversation(conversationId: string): Promise<boolean>;
  forgetConversations(contactId: string): Promise<number>;
}

/** Who said a line in a recalled passage. */
const SPEAKER_LABEL: Readonly<Record<ConversationTurnInput['role'], string>> = Object.freeze({
  party: 'Caller',
  assistant: 'Assistant',
});

/**
 * The two texts a storage keeps for one conversation: `text` is what `recall` returns, one line per
 * turn with who said it, and `spoken` is what is searched, the words alone. Line breaks inside a
 * turn become spaces, so nobody can speak a line that looks like someone else's.
 */
export function conversationTexts(turns: readonly ConversationTurnInput[]): { text: string; spoken: string } {
  const lines = turns
    .map((turn) => ({ label: SPEAKER_LABEL[turn.role], said: turn.text.replace(/\s+/g, ' ').trim() }))
    .filter((line) => line.said.length > 0);
  return {
    text: lines.map((line) => `${line.label}: ${line.said}`).join('\n'),
    spoken: lines.map((line) => line.said).join('\n'),
  };
}

/** In-memory `ConversationStorage` for tests and non-SQLite hosts. */
export function createMemoryConversationStorage(): ConversationStorage {
  interface StoredConversation {
    contactId: string;
    conversationId: string;
    day: string;
    text: string;
    tokens: Set<string>;
  }
  const conversations = new Map<string, StoredConversation>();
  const dayOf = (iso: string): string => iso.slice(0, 10);

  return {
    async putConversation(contactId, input) {
      const day = dayOf(input.startedAt);
      const { text, spoken } = conversationTexts(input.turns);
      const tokens = new Set(tokenise(`${day} ${spoken}`));
      conversations.set(input.conversationId, {
        contactId,
        conversationId: input.conversationId,
        day,
        text,
        tokens,
      });
    },
    async recall(contactId, query, opts = {}) {
      const limit = Math.max(0, opts.limit ?? 5);
      const queryTokens = tokenise(query);
      if (queryTokens.length === 0 || limit === 0) return Object.freeze([]);
      const scored: { passage: RecallPassage; score: number }[] = [];
      for (const conv of conversations.values()) {
        if (conv.contactId !== contactId) continue;
        if (opts.excludeConversation !== undefined && conv.conversationId === opts.excludeConversation) continue;
        let matched = 0;
        for (const token of queryTokens) {
          if (conv.tokens.has(token)) matched++;
        }
        if (matched > 0) {
          scored.push({
            passage: Object.freeze({ conversationId: conv.conversationId, day: conv.day, text: conv.text }),
            score: matched / queryTokens.length,
          });
        }
      }
      scored.sort((a, b) => b.score - a.score || b.passage.day.localeCompare(a.passage.day));
      return Object.freeze(scored.slice(0, limit).map((s) => s.passage));
    },
    async removeConversation(conversationId) {
      return conversations.delete(conversationId);
    },
    async forgetConversations(contactId) {
      let removed = 0;
      for (const [id, conv] of conversations.entries()) {
        if (conv.contactId === contactId) {
          conversations.delete(id);
          removed++;
        }
      }
      return removed;
    },
  };
}
