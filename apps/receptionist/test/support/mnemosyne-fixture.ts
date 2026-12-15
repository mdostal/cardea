// In-memory fake Mnemosyne server for zero-network tests (`CARDEA_TEST=1`, M6-08).
// Implements install spaces, per-receptionist keys scoped to knowledge levels (D58),
// exact records, graph, conversations/recall, multi-layer forget, and outage simulation.
import type {
  ExportRecord,
  KnowledgeEdge,
  KnowledgeKey,
  KnowledgeKeyKind,
  KnowledgeNode,
  MemoryEntry,
  MemoryProvenance,
  MemoryScopeKind,
  MemoryVisibility,
  RecallPassage,
  SearchHit,
} from '@cardea/conversation';
import type {
  MnemosyneClient,
  MnemosyneConversationPayload,
  MnemosyneForgetResponse,
  MnemosyneRecordPayload,
} from '../../src/adapters/memory/mnemosyne/index.js';

interface StoredRecord {
  readonly scope: MemoryScopeKind;
  readonly contactId?: string;
  readonly key: string;
  readonly value: unknown;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly sourceReceptionistId?: string;
  readonly level?: string;
}

interface StoredNode {
  readonly node: KnowledgeNode;
  keys: KnowledgeKey[];
  readonly level?: string;
}

interface StoredConversation {
  readonly contactId: string;
  readonly conversationId: string;
  readonly day: string;
  readonly text: string;
  readonly spoken: string;
  readonly sourceReceptionistId?: string;
  readonly level?: string;
}

interface SpaceData {
  readonly records: Map<string, StoredRecord>;
  readonly nodes: Map<string, StoredNode>;
  readonly edges: KnowledgeEdge[];
  readonly conversations: Map<string, StoredConversation>;
}

interface KeyBinding {
  readonly spaceId: string;
  readonly allowedLevels: ReadonlySet<string>;
}

function recordKey(
  scope: MemoryScopeKind,
  level: string | undefined,
  contactId: string | undefined,
  key: string,
): string {
  return `${scope}::${scope === 'receptionist' ? (level ?? '-') : '*'}::${contactId ?? '-'}::${key}`;
}

function tokenise(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export interface FixtureMnemosyneServer {
  /** When true, every request fails as if Mnemosyne stopped answering. */
  down: boolean;
  /** Issues a key for one receptionist inside one install space, limited to `levels`. */
  issueKey(spaceId: string, levels: readonly string[]): string;
  /** Connects a `MnemosyneClient` authenticated with `apiKey` against `spaceId`. */
  connect(spaceId: string, apiKey: string): MnemosyneClient;
  /** Test seam for conformance: rewrites stored records/nodes in a space. */
  rewriteSpace(spaceId: string, fn: (stored: string) => string): void;
}

export function createFixtureMnemosyneServer(): FixtureMnemosyneServer {
  const spaces = new Map<string, SpaceData>();
  const keys = new Map<string, KeyBinding>();
  let keyCounter = 0;

  function ensureSpace(spaceId: string): SpaceData {
    let space = spaces.get(spaceId);
    if (space === undefined) {
      space = {
        records: new Map(),
        nodes: new Map(),
        edges: [],
        conversations: new Map(),
      };
      spaces.set(spaceId, space);
    }
    return space;
  }

  const server: FixtureMnemosyneServer = {
    down: false,

    issueKey(spaceId: string, levels: readonly string[]): string {
      ensureSpace(spaceId);
      const token = `mnem_test_${++keyCounter}_${spaceId}`;
      keys.set(token, { spaceId, allowedLevels: new Set(levels) });
      return token;
    },

    connect(spaceId: string, apiKey: string): MnemosyneClient {
      function auth(): { space: SpaceData; allowedLevels: ReadonlySet<string> } {
        if (server.down) {
          throw new Error('Mnemosyne unavailable');
        }
        const binding = keys.get(apiKey);
        if (binding === undefined || binding.spaceId !== spaceId) {
          throw new Error('Mnemosyne unauthorized: invalid key for space');
        }
        return { space: ensureSpace(binding.spaceId), allowedLevels: binding.allowedLevels };
      }

      function levelAllowed(allowed: ReadonlySet<string>, level: string | undefined): boolean {
        if (level === undefined) return true;
        return allowed.has(level);
      }

      return {
        async health(): Promise<boolean> {
          return !server.down;
        },

        async putRecord(payload: MnemosyneRecordPayload): Promise<void> {
          const { space, allowedLevels } = auth();
          if (!levelAllowed(allowedLevels, payload.level)) {
            throw new Error('Mnemosyne forbidden: level outside key scope');
          }
          space.records.set(recordKey(payload.scope, payload.level, payload.contactId, payload.key), { ...payload });
        },

        async getRecord(params): Promise<MemoryEntry | undefined> {
          const { space, allowedLevels } = auth();
          let stored: StoredRecord | undefined;
          if (params.scope === 'install') {
            stored = space.records.get(recordKey('install', undefined, params.contactId, params.key));
          } else {
            for (const rec of space.records.values()) {
              if (
                rec.scope === 'receptionist' &&
                rec.contactId === params.contactId &&
                rec.key === params.key &&
                levelAllowed(allowedLevels, rec.level)
              ) {
                stored = rec;
                break;
              }
            }
          }
          if (stored === undefined) return undefined;
          if (!levelAllowed(allowedLevels, stored.level)) return undefined;
          if (
            params.sourceReceptionistId !== undefined &&
            stored.sourceReceptionistId !== params.sourceReceptionistId
          ) {
            return undefined;
          }
          return {
            value: stored.value,
            visibility: stored.visibility,
            provenance: stored.provenance,
            ...(stored.sourceReceptionistId !== undefined ? { sourceReceptionistId: stored.sourceReceptionistId } : {}),
          };
        },

        async putConversation(payload: MnemosyneConversationPayload): Promise<void> {
          const { space, allowedLevels } = auth();
          if (!levelAllowed(allowedLevels, payload.level)) {
            throw new Error('Mnemosyne forbidden: level outside key scope');
          }
          space.conversations.set(payload.conversationId, { ...payload });
        },

        async recall(params): Promise<readonly RecallPassage[]> {
          const { space, allowedLevels } = auth();
          const queryTokens = new Set(tokenise(params.query));
          if (queryTokens.size === 0) return [];
          const scored: { passage: RecallPassage; score: number }[] = [];
          for (const conv of space.conversations.values()) {
            if (conv.contactId !== params.contactId) continue;
            if (conv.conversationId === params.excludeConversation) continue;
            if (!levelAllowed(allowedLevels, conv.level)) continue;
            if (
              params.sourceReceptionistId !== undefined &&
              conv.sourceReceptionistId !== params.sourceReceptionistId
            ) {
              continue;
            }
            const docTokens = tokenise(conv.spoken);
            let overlap = 0;
            for (const tok of docTokens) {
              if (queryTokens.has(tok)) overlap++;
            }
            if (overlap > 0) {
              scored.push({
                passage: { conversationId: conv.conversationId, day: conv.day, text: conv.text },
                score: overlap,
              });
            }
          }
          scored.sort((a, b) => b.score - a.score || b.passage.day.localeCompare(a.passage.day));
          const limit = params.limit ?? 5;
          return scored.slice(0, Math.max(0, limit)).map((s) => s.passage);
        },

        async removeConversation(conversationId: string): Promise<boolean> {
          const { space, allowedLevels } = auth();
          const existing = space.conversations.get(conversationId);
          if (existing === undefined || !levelAllowed(allowedLevels, existing.level)) return false;
          return space.conversations.delete(conversationId);
        },

        async forget(contactId: string): Promise<MnemosyneForgetResponse> {
          const { space } = auth();
          let recordsRemoved = 0;
          for (const [k, rec] of space.records.entries()) {
            if (rec.contactId === contactId) {
              space.records.delete(k);
              recordsRemoved++;
            }
          }

          let nodesRemoved = 0;
          let keysRemoved = 0;
          const removedNodeIds = new Set<string>();
          for (const [id, entry] of space.nodes.entries()) {
            if (entry.node.contactId === contactId) {
              removedNodeIds.add(id);
              keysRemoved += entry.keys.length;
              space.nodes.delete(id);
              nodesRemoved++;
            }
          }

          let edgesRemoved = 0;
          for (let i = space.edges.length - 1; i >= 0; i--) {
            const e = space.edges[i];
            if (e !== undefined && (removedNodeIds.has(e.from) || removedNodeIds.has(e.to))) {
              space.edges.splice(i, 1);
              edgesRemoved++;
            }
          }

          let conversationsRemoved = 0;
          for (const [id, conv] of space.conversations.entries()) {
            if (conv.contactId === contactId) {
              space.conversations.delete(id);
              conversationsRemoved++;
            }
          }

          return {
            contactId,
            nodesRemoved,
            keysRemoved,
            edgesRemoved,
            recordsRemoved,
            conversationsRemoved,
            layers: {
              records: recordsRemoved,
              nodes: nodesRemoved,
              keys: keysRemoved,
              edges: edgesRemoved,
              conversations: conversationsRemoved,
            },
          };
        },

        async upsertNode(input): Promise<KnowledgeNode> {
          const { space, allowedLevels } = auth();
          if (!levelAllowed(allowedLevels, input.level)) {
            throw new Error('Mnemosyne forbidden: level outside key scope');
          }
          const existing = space.nodes.get(input.id);
          const now = new Date().toISOString();
          const node: KnowledgeNode = {
            id: input.id,
            kind: input.kind,
            title: input.title,
            ...(input.body !== undefined ? { body: input.body } : {}),
            props: { ...(input.props ?? {}) },
            visibility: input.visibility ?? 'private',
            provenance: input.provenance,
            ...(input.contactId !== undefined ? { contactId: input.contactId } : {}),
            created_at: existing?.node.created_at ?? now,
            updated_at: now,
          };
          space.nodes.set(input.id, {
            node,
            keys: existing?.keys ?? [],
            ...(input.level !== undefined ? { level: input.level } : {}),
          });
          return node;
        },

        async getNode(id: string): Promise<KnowledgeNode | undefined> {
          const { space, allowedLevels } = auth();
          const entry = space.nodes.get(id);
          if (entry === undefined || !levelAllowed(allowedLevels, entry.level)) return undefined;
          return entry.node;
        },

        async removeNode(id: string): Promise<boolean> {
          const { space, allowedLevels } = auth();
          const entry = space.nodes.get(id);
          if (entry === undefined || !levelAllowed(allowedLevels, entry.level)) return false;
          space.nodes.delete(id);
          for (let i = space.edges.length - 1; i >= 0; i--) {
            const e = space.edges[i];
            if (e !== undefined && (e.from === id || e.to === id)) space.edges.splice(i, 1);
          }
          return true;
        },

        async listNodes(listOpts): Promise<readonly KnowledgeNode[]> {
          const { space, allowedLevels } = auth();
          let nodes = [...space.nodes.values()]
            .filter((entry) => levelAllowed(allowedLevels, entry.level))
            .map((entry) => entry.node);
          if (listOpts?.kind !== undefined) {
            nodes = nodes.filter((n) => n.kind === listOpts.kind);
          }
          nodes.sort((a, b) => a.id.localeCompare(b.id));
          const afterId = listOpts?.after;
          if (afterId !== undefined) {
            nodes = nodes.filter((n) => n.id > afterId);
          }
          if (listOpts?.limit !== undefined) {
            nodes = nodes.slice(0, Math.max(0, listOpts.limit));
          }
          return nodes;
        },

        async setKeys(id: string, nodeKeys: readonly KnowledgeKey[]): Promise<void> {
          const { space, allowedLevels } = auth();
          const entry = space.nodes.get(id);
          if (entry === undefined || !levelAllowed(allowedLevels, entry.level)) return;
          entry.keys = nodeKeys.map((k) => ({ kind: k.kind, value: k.value.trim().toLowerCase() }));
        },

        async lookup(kind: KnowledgeKeyKind, value: string): Promise<readonly KnowledgeNode[]> {
          const { space, allowedLevels } = auth();
          const needle = value.trim().toLowerCase();
          const matches: KnowledgeNode[] = [];
          for (const entry of space.nodes.values()) {
            if (!levelAllowed(allowedLevels, entry.level)) continue;
            if (entry.keys.some((k) => k.kind === kind && k.value === needle)) {
              matches.push(entry.node);
            }
          }
          return matches;
        },

        async link(edge: KnowledgeEdge): Promise<void> {
          const { space } = auth();
          space.edges.push({ ...edge });
        },

        async unlink(from: string, to: string, rel: string): Promise<boolean> {
          const { space } = auth();
          const before = space.edges.length;
          for (let i = space.edges.length - 1; i >= 0; i--) {
            const e = space.edges[i];
            if (e !== undefined && e.from === from && e.to === to && e.rel === rel) {
              space.edges.splice(i, 1);
            }
          }
          return space.edges.length < before;
        },

        async neighbours(id: string, nOpts): Promise<readonly KnowledgeNode[]> {
          const { space, allowedLevels } = auth();
          const maxDepth = nOpts?.depth ?? 1;
          const visited = new Set<string>([id]);
          let frontier = new Set<string>([id]);
          const result: KnowledgeNode[] = [];
          for (let d = 0; d < maxDepth && frontier.size > 0; d++) {
            const next = new Set<string>();
            for (const current of frontier) {
              for (const edge of space.edges) {
                if (edge.from !== current) continue;
                if (nOpts?.rel !== undefined && edge.rel !== nOpts.rel) continue;
                if (nOpts?.at !== undefined) {
                  if (edge.valid_from !== undefined && edge.valid_from > nOpts.at) continue;
                  if (edge.valid_to !== undefined && edge.valid_to < nOpts.at) continue;
                }
                if (!visited.has(edge.to)) {
                  visited.add(edge.to);
                  next.add(edge.to);
                  const entry = space.nodes.get(edge.to);
                  if (entry !== undefined && levelAllowed(allowedLevels, entry.level)) {
                    result.push(entry.node);
                  }
                }
              }
            }
            frontier = next;
          }
          return result;
        },

        async searchNodes(query: string, sOpts): Promise<readonly SearchHit[]> {
          const { space, allowedLevels } = auth();
          const q = query.trim().toLowerCase();
          if (q.length === 0) return [];
          const hits: SearchHit[] = [];
          for (const entry of space.nodes.values()) {
            if (!levelAllowed(allowedLevels, entry.level)) continue;
            if (sOpts?.kinds !== undefined && !sOpts.kinds.includes(entry.node.kind)) continue;
            const hay = `${entry.node.title} ${entry.node.body ?? ''}`.toLowerCase();
            if (hay.includes(q)) {
              hits.push({
                node: entry.node,
                score: 1,
                ...(entry.node.body !== undefined ? { snippet: entry.node.body.slice(0, 160) } : {}),
              });
            }
          }
          return sOpts?.limit !== undefined ? hits.slice(0, Math.max(0, sOpts.limit)) : hits;
        },

        async exportAll(): Promise<readonly ExportRecord[]> {
          const { space, allowedLevels } = auth();
          const out: ExportRecord[] = [];
          const allowedNodeIds = new Set<string>();
          for (const entry of space.nodes.values()) {
            if (!levelAllowed(allowedLevels, entry.level)) continue;
            allowedNodeIds.add(entry.node.id);
            out.push({ type: 'node', node: entry.node });
            for (const k of entry.keys) {
              out.push({ type: 'key', nodeId: entry.node.id, kind: k.kind, value: k.value });
            }
          }
          for (const edge of space.edges) {
            if (allowedNodeIds.has(edge.from) && allowedNodeIds.has(edge.to)) {
              out.push({ type: 'edge', edge });
            }
          }
          return out;
        },

        async close(): Promise<void> {},
      };
    },

    rewriteSpace(spaceId: string, fn: (stored: string) => string): void {
      const space = spaces.get(spaceId);
      if (space === undefined) return;
      for (const [k, rec] of space.records.entries()) {
        const rewritten = JSON.parse(fn(JSON.stringify(rec))) as StoredRecord;
        space.records.set(k, rewritten);
      }
      for (const [id, entry] of space.nodes.entries()) {
        const rewrittenNode = JSON.parse(fn(JSON.stringify(entry.node))) as KnowledgeNode;
        space.nodes.set(id, { ...entry, node: rewrittenNode });
      }
    },
  };

  return server;
}
