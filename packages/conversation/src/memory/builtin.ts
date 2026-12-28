// `memory.builtin`: the memory adapter that ships with the engine (R0.6). It
// keeps JSON records in the `ScopeStorage` the host gives it, and when given a
// `GraphStorage` it also provides the knowledge graph, search, erase and export
// features. The adapter id stays `memory.builtin`.
//
// Storage layout (inside this adapter's own key prefix):
// - `e:["<contact id>"|null,"<key>"]` holds one record as JSON:
//   `{ v: 1, value, visibility, provenance }`;
// - `public-index` holds the keys of the scope-wide public records as a JSON
//   list, because `ScopeStorage` has no way to enumerate keys;
// - `c:<contactId>` holds the keys written for that contact so `forget` can
//   erase them cleanly.
import { z } from 'zod';
import type { AdapterDescriptor } from '../capabilities/descriptor.js';
import type { ScopeStorage } from '../capabilities/scope.js';
import {
  type ConversationRecordInput,
  checkKey,
  checkPut,
  contactIdOf,
  type ExportRecord,
  type ForgetReport,
  type KnowledgeEdge,
  type KnowledgeGraph,
  type KnowledgeNode,
  type MemoryCapability,
  type MemoryEntry,
  type MemoryFeatures,
  type MemoryGetOptions,
  MemoryRefusedError,
  type MemoryScopeKind,
  type MemoryWriter,
  mayHoldPrivate,
  type RecallOptions,
  type RecallPassage,
  readProvenance,
  readVisibility,
  type SearchHit,
  writerProvenance,
} from './contract.js';
import {
  type ConversationStorage,
  type GraphStorage,
  normaliseKey,
  type StoredEdgeRow,
  type StoredNodeRow,
} from './graph-storage.js';
import { KNOWLEDGE_NEIGHBOURS_MAX_DEPTH, KNOWLEDGE_SEARCH_MAX_LIMIT, validateNode } from './kinds.js';
import {
  PUBLIC_SEARCH_MAX_LIMIT,
  type PublicEntry,
  type PublicKnowledgeReader,
  parsePublicEntry,
} from './public-entry.js';

export const MEMORY_BUILTIN_ID = 'memory.builtin';

const PUBLIC_INDEX = 'public-index';
const contactIndexKey = (contactId: string): string => `c:${contactId}`;

const slot = (contactId: string | undefined, key: string): string => `e:${JSON.stringify([contactId ?? null, key])}`;

/** Parses stored JSON; anything unreadable is `undefined`. */
function parse(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hydrateNode(row: StoredNodeRow): KnowledgeNode {
  return Object.freeze({
    id: row.id,
    kind: row.kind,
    title: row.title,
    ...(row.body !== undefined ? { body: row.body } : {}),
    props: Object.freeze({ ...row.props }),
    visibility: readVisibility(row.visibility),
    provenance: readProvenance(row.provenance),
    ...(row.contactId !== undefined ? { contactId: row.contactId } : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
}

function hydrateEdge(row: StoredEdgeRow): KnowledgeEdge {
  return Object.freeze({
    from: row.from,
    to: row.to,
    rel: row.rel,
    ...(row.valid_from !== undefined ? { valid_from: row.valid_from } : {}),
    ...(row.valid_to !== undefined ? { valid_to: row.valid_to } : {}),
    visibility: readVisibility(row.visibility),
    provenance: readProvenance(row.provenance),
  });
}

export interface BuiltinMemoryOptions {
  /** Optional graph storage port; when provided, graph, search, erase and export are enabled. */
  graph?: GraphStorage;
  /** Optional conversation storage port; when provided, the `conversations` feature is enabled. */
  conversations?: ConversationStorage;
  /** Optional install-wide storage port; when provided, `scope: 'install'` reads and writes here (D58). */
  installStorage?: ScopeStorage;
}

/** The memory of one scope over that scope's storage, with optional graph, conversation and install storage. */
export function createBuiltinMemory(storage: ScopeStorage, opts?: BuiltinMemoryOptions): MemoryCapability {
  const graphStorage = opts?.graph;
  const conversationStorage = opts?.conversations;
  const installStorage = opts?.installStorage;

  const storageFor = (scope: MemoryScopeKind | undefined): ScopeStorage =>
    scope === 'install' && installStorage !== undefined ? installStorage : storage;

  // Writes run one after another, so two puts cannot interleave on the indexes.
  let writes: Promise<void> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writes.then(task);
    writes = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const readStringList = async (indexKey: string, target: ScopeStorage = storage): Promise<string[]> => {
    const stored = parse(await target.get(indexKey));
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : [];
  };

  const trackContactKey = async (contactId: string, key: string, target: ScopeStorage = storage): Promise<void> => {
    const indexKey = contactIndexKey(contactId);
    const list = await readStringList(indexKey, target);
    if (!list.includes(key)) {
      await target.set(indexKey, JSON.stringify([...list, key]));
    }
  };

  const stored = async (
    contactId: string | undefined,
    key: string,
    target: ScopeStorage = storage,
  ): Promise<Record<string, unknown> | undefined> => {
    const record = parse(await target.get(slot(contactId, key)));
    return isRecord(record) && 'value' in record ? record : undefined;
  };

  const entry = async (key: string, getOpts: MemoryGetOptions = {}): Promise<MemoryEntry | undefined> => {
    checkKey(key);
    const contactId = contactIdOf(getOpts.contact);
    const target = storageFor(getOpts.scope);
    let record = await stored(contactId, key, target);
    if (
      record === undefined &&
      getOpts.scope === undefined &&
      contactId !== undefined &&
      installStorage !== undefined
    ) {
      record = await stored(contactId, key, installStorage);
    }
    if (record === undefined) return undefined;
    // A record about a contact is always private, whatever its stored visibility says.
    const visibility = contactId === undefined ? readVisibility(record.visibility) : 'private';
    if (contactId !== undefined && !mayHoldPrivate(getOpts.contact)) return undefined;
    const sourceReceptionistId =
      typeof record.sourceReceptionistId === 'string' ? record.sourceReceptionistId : undefined;
    if (getOpts.sourceReceptionistId !== undefined && sourceReceptionistId !== getOpts.sourceReceptionistId) {
      return undefined;
    }
    return Object.freeze({
      value: record.value,
      visibility,
      provenance: readProvenance(record.provenance),
      ...(sourceReceptionistId !== undefined ? { sourceReceptionistId } : {}),
    });
  };

  const publicEntries = async (): Promise<readonly PublicEntry[]> => {
    const entries: PublicEntry[] = [];
    const seen = new Set<string>();
    for (const key of await readStringList(PUBLIC_INDEX)) {
      const record = await stored(undefined, key);
      if (record === undefined || record.visibility !== 'public') continue;
      const parsed = parsePublicEntry(record.value);
      if (parsed === undefined || seen.has(parsed.id)) continue;
      seen.add(parsed.id);
      entries.push(parsed);
    }
    return Object.freeze(entries);
  };

  const publicSearch =
    graphStorage === undefined
      ? undefined
      : async (query: string, searchOpts?: { limit?: number }): Promise<readonly PublicEntry[]> => {
          const limit = Math.min(Math.max(1, searchOpts?.limit ?? PUBLIC_SEARCH_MAX_LIMIT), PUBLIC_SEARCH_MAX_LIMIT);
          const hits = await graphStorage.searchText('public', query, limit);
          if (hits.length === 0) return Object.freeze([]);
          const byId = new Map((await publicEntries()).map((e) => [e.id, e]));
          const results: PublicEntry[] = [];
          for (const hit of hits) {
            const item = byId.get(hit.id);
            if (item !== undefined) results.push(item);
            if (results.length >= limit) break;
          }
          return Object.freeze(results);
        };

  const ownReader: PublicKnowledgeReader = Object.freeze({
    list: publicEntries,
    get: async (id: string) => (await publicEntries()).find((item) => item.id === id),
    ...(publicSearch !== undefined ? { search: publicSearch } : {}),
  });
  const reader: PublicKnowledgeReader = graphStorage?.publicReader ?? ownReader;

  /**
   * Keeps the node of a public entry that was stored with `put` in step with its record, for a
   * storage that projects nodes itself. A node the graph holds for another reason is left as it is.
   */
  const syncEntryNode = async (
    graph: GraphStorage,
    key: string,
    previous: PublicEntry | undefined,
    next: PublicEntry | undefined,
    provenance: StoredNodeRow['provenance'],
  ): Promise<void> => {
    if (previous !== undefined && previous.id !== next?.id) {
      if ((await graph.getNode(previous.id))?.props.key === key) {
        await graph.deleteNode(previous.id);
        await graph.removeText('all', previous.id);
      }
    }
    if (next === undefined) return;
    const held = await graph.getNode(next.id);
    if (held !== undefined && held.props.key !== key) return;
    await graph.putNode({
      id: next.id,
      kind: next.kind,
      title: next.title,
      body: next.body,
      props: { key },
      visibility: 'public',
      provenance,
      created_at: held?.created_at ?? next.updated_at,
      updated_at: next.updated_at,
    });
    await graph.indexText('all', next.id, next.title, next.body);
  };

  const features: MemoryFeatures = Object.freeze({
    graph: graphStorage !== undefined,
    search: graphStorage !== undefined,
    erase: graphStorage !== undefined,
    export: graphStorage !== undefined,
    conversations: conversationStorage !== undefined,
    ...(installStorage !== undefined ? { installScope: true } : {}),
  });

  const makeGraph = (writer: MemoryWriter): KnowledgeGraph => {
    if (graphStorage === undefined) {
      throw new Error('graph feature is not enabled on this memory instance');
    }
    const stampedProvenance = writerProvenance(writer);

    const graph: KnowledgeGraph = {
      async upsertNode(input) {
        const validated = validateNode(input);
        return serial(async () => {
          const existing = await graphStorage.getNode(validated.id);
          const now = new Date().toISOString();
          const row: StoredNodeRow = {
            id: validated.id,
            kind: validated.kind,
            title: validated.title,
            ...(validated.body !== undefined ? { body: validated.body } : {}),
            props: { ...validated.props },
            visibility: validated.visibility,
            provenance: stampedProvenance,
            ...(validated.contactId !== undefined ? { contactId: validated.contactId } : {}),
            created_at: existing?.created_at ?? now,
            updated_at: now,
          };
          await graphStorage.putNode(row);
          await graphStorage.indexText('all', row.id, row.title, row.body ?? '');
          return hydrateNode(row);
        });
      },

      async getNode(id) {
        const row = await graphStorage.getNode(id);
        return row === undefined ? undefined : hydrateNode(row);
      },

      async removeNode(id) {
        return serial(async () => {
          const deleted = await graphStorage.deleteNode(id);
          await graphStorage.deleteKeysForNode(id);
          await graphStorage.deleteEdgesForNode(id);
          await graphStorage.removeText('all', id);
          if (graphStorage.publicReader === undefined) await graphStorage.removeText('public', id);
          return deleted;
        });
      },

      async listNodes(listOpts) {
        const rows = await graphStorage.listNodes(listOpts);
        return Object.freeze(rows.map(hydrateNode));
      },

      async setKeys(id, keys) {
        await serial(async () => {
          const rows = keys.map((k) => ({
            nodeId: id,
            kind: k.kind,
            value: k.value,
            normalised: normaliseKey(k.kind, k.value),
          }));
          await graphStorage.replaceKeys(id, rows);
        });
      },

      async lookup(kind, value) {
        const normalised = normaliseKey(kind, value);
        const ids = await graphStorage.findNodesByKey(kind, normalised);
        const out: KnowledgeNode[] = [];
        for (const id of ids) {
          const row = await graphStorage.getNode(id);
          if (row !== undefined) out.push(hydrateNode(row));
        }
        return Object.freeze(out);
      },

      async link(edge) {
        await serial(async () => {
          await graphStorage.putEdge({
            from: edge.from,
            to: edge.to,
            rel: edge.rel,
            ...(edge.valid_from !== undefined ? { valid_from: edge.valid_from } : {}),
            ...(edge.valid_to !== undefined ? { valid_to: edge.valid_to } : {}),
            visibility: readVisibility(edge.visibility),
            provenance: stampedProvenance,
          });
        });
      },

      async unlink(from, to, rel) {
        return serial(() => graphStorage.deleteEdge(from, to, rel));
      },

      async neighbours(id, neighbourOpts = {}) {
        const maxDepth = Math.min(Math.max(1, neighbourOpts.depth ?? 1), KNOWLEDGE_NEIGHBOURS_MAX_DEPTH) as 1 | 2 | 3;
        const at = neighbourOpts.at ?? new Date().toISOString();
        if (graphStorage.neighbours !== undefined) {
          const rows = await graphStorage.neighbours(id, {
            ...(neighbourOpts.rel !== undefined ? { rel: neighbourOpts.rel } : {}),
            depth: maxDepth,
            at,
          });
          return Object.freeze(rows.map(hydrateNode));
        }
        const visited = new Set<string>([id]);
        const result: KnowledgeNode[] = [];
        let frontier: string[] = [id];

        for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
          const nextFrontier: string[] = [];
          for (const current of frontier) {
            const edges = await graphStorage.edgesFrom(current, neighbourOpts.rel);
            for (const edge of edges) {
              if (edge.valid_from !== undefined && at < edge.valid_from) continue;
              if (edge.valid_to !== undefined && at > edge.valid_to) continue;
              if (visited.has(edge.to)) continue;
              visited.add(edge.to);
              const target = await graphStorage.getNode(edge.to);
              if (target !== undefined) {
                result.push(hydrateNode(target));
                nextFrontier.push(edge.to);
              }
            }
          }
          frontier = nextFrontier;
        }
        return Object.freeze(result);
      },

      async search(query, searchOpts = {}) {
        const limit = Math.min(Math.max(1, searchOpts.limit ?? KNOWLEDGE_SEARCH_MAX_LIMIT), KNOWLEDGE_SEARCH_MAX_LIMIT);
        const kindSet = searchOpts.kinds !== undefined ? new Set(searchOpts.kinds) : undefined;
        // Fetch more candidates when filtering by kind so we can still fill `limit`.
        const rawHits = await graphStorage.searchText('all', query, kindSet ? limit * 4 : limit);
        const hits: SearchHit[] = [];
        for (const hit of rawHits) {
          const row = await graphStorage.getNode(hit.id);
          if (row === undefined) continue;
          if (kindSet !== undefined && !kindSet.has(row.kind)) continue;
          hits.push(
            Object.freeze({
              node: hydrateNode(row),
              score: hit.score,
              ...(hit.snippet !== undefined ? { snippet: hit.snippet } : {}),
            }),
          );
          if (hits.length >= limit) break;
        }
        return Object.freeze(hits);
      },
    };
    return Object.freeze(graph);
  };

  const forget =
    graphStorage === undefined
      ? undefined
      : async (contactId: string): Promise<ForgetReport> => {
          if (typeof contactId !== 'string' || contactId.length === 0) {
            throw new TypeError('contactId must be a non-empty string');
          }
          return serial(async () => {
            const nodes = await graphStorage.nodesByContact(contactId);
            let nodesRemoved = 0;
            let keysRemoved = 0;
            let edgesRemoved = 0;
            for (const node of nodes) {
              if (await graphStorage.deleteNode(node.id)) nodesRemoved++;
              keysRemoved += await graphStorage.deleteKeysForNode(node.id);
              edgesRemoved += await graphStorage.deleteEdgesForNode(node.id);
              await graphStorage.removeText('all', node.id);
              if (graphStorage.publicReader === undefined) await graphStorage.removeText('public', node.id);
            }
            const kvKeys = await readStringList(contactIndexKey(contactId));
            let recordsRemoved = 0;
            for (const key of kvKeys) {
              await storage.delete(slot(contactId, key));
              recordsRemoved++;
            }
            if (kvKeys.length > 0) {
              await storage.delete(contactIndexKey(contactId));
            }
            if (installStorage !== undefined) {
              const installKeys = await readStringList(contactIndexKey(contactId), installStorage);
              for (const key of installKeys) {
                await installStorage.delete(slot(contactId, key));
                recordsRemoved++;
              }
              if (installKeys.length > 0) {
                await installStorage.delete(contactIndexKey(contactId));
              }
            }
            const conversationsRemoved =
              conversationStorage !== undefined ? await conversationStorage.forgetConversations(contactId) : undefined;
            return Object.freeze({
              contactId,
              nodesRemoved,
              keysRemoved,
              edgesRemoved,
              recordsRemoved,
              ...(conversationsRemoved !== undefined ? { conversationsRemoved } : {}),
            });
          });
        };

  const putConversation =
    conversationStorage === undefined
      ? undefined
      : async (
          contact: Parameters<NonNullable<MemoryCapability['putConversation']>>[0],
          input: ConversationRecordInput,
        ): Promise<void> => {
          const contactId = contactIdOf(contact);
          if (contactId === undefined || !mayHoldPrivate(contact)) {
            throw new MemoryRefusedError('assurance');
          }
          if (typeof input.conversationId !== 'string' || input.conversationId.length === 0) {
            throw new TypeError('conversationId must be a non-empty string');
          }
          await serial(async () => {
            await conversationStorage.putConversation(contactId, input);
          });
        };

  const recall =
    conversationStorage === undefined
      ? undefined
      : async (
          contact: Parameters<NonNullable<MemoryCapability['recall']>>[0],
          query: string,
          recallOpts?: RecallOptions,
        ): Promise<readonly RecallPassage[]> => {
          const contactId = contactIdOf(contact);
          if (contactId === undefined || !mayHoldPrivate(contact)) return Object.freeze([]);
          return conversationStorage.recall(contactId, query, recallOpts);
        };

  const removeConversation =
    conversationStorage === undefined
      ? undefined
      : async (conversationId: string): Promise<boolean> => {
          if (typeof conversationId !== 'string' || conversationId.length === 0) return false;
          return serial(() => conversationStorage.removeConversation(conversationId));
        };

  const exportAll =
    graphStorage === undefined
      ? undefined
      : async function* (): AsyncIterable<ExportRecord> {
          for (const row of await graphStorage.allNodes()) {
            yield Object.freeze({ type: 'node' as const, node: hydrateNode(row) });
          }
          for (const key of await graphStorage.allKeys()) {
            yield Object.freeze({
              type: 'key' as const,
              nodeId: key.nodeId,
              kind: key.kind,
              value: key.value,
            });
          }
          for (const edge of await graphStorage.allEdges()) {
            yield Object.freeze({ type: 'edge' as const, edge: hydrateEdge(edge) });
          }
        };

  const memory: MemoryCapability = {
    async put(key, value, putOpts) {
      const { json, contactId, visibility, provenance } = checkPut(key, value, putOpts);
      const parsedValue: unknown = JSON.parse(json);
      const target = storageFor(putOpts?.scope);
      await serial(async () => {
        const before =
          contactId === undefined && target === storage
            ? parsePublicEntry((await stored(undefined, key))?.value)
            : undefined;
        await target.set(
          slot(contactId, key),
          JSON.stringify({
            v: 1,
            value: parsedValue,
            visibility,
            provenance,
            ...(putOpts?.sourceReceptionistId !== undefined
              ? { sourceReceptionistId: putOpts.sourceReceptionistId }
              : {}),
          }),
        );
        if (contactId !== undefined) {
          await trackContactKey(contactId, key, target);
          return;
        }
        if (target !== storage) return;
        const index = await readStringList(PUBLIC_INDEX);
        const listed = index.includes(key);
        const parsedPublic = visibility === 'public' ? parsePublicEntry(parsedValue) : undefined;
        if (visibility === 'public' && !listed) await storage.set(PUBLIC_INDEX, JSON.stringify([...index, key]));
        if (visibility !== 'public' && listed) {
          await storage.set(PUBLIC_INDEX, JSON.stringify(index.filter((item) => item !== key)));
        }
        if (graphStorage?.publicReader !== undefined) {
          await syncEntryNode(graphStorage, key, before, parsedPublic, provenance);
        } else if (graphStorage !== undefined) {
          if (parsedPublic !== undefined) {
            await graphStorage.indexText('public', parsedPublic.id, parsedPublic.title, parsedPublic.body);
          } else {
            await graphStorage.removeText('public', key);
          }
        }
      });
    },
    async putForContact(contactId, key, value) {
      if (typeof contactId !== 'string' || contactId.length === 0) {
        throw new TypeError('a contact needs a contact id');
      }
      checkKey(key);
      if (typeof value !== 'string') {
        throw new TypeError('putForContact value must be a string');
      }
      await serial(async () => {
        await storage.set(
          slot(contactId, key),
          JSON.stringify({ v: 1, value, visibility: 'private', provenance: 'operator' }),
        );
        await trackContactKey(contactId, key);
      });
    },
    get: async (key, getOpts) => (await entry(key, getOpts))?.value,
    entry,
    public: () => reader,
    features: () => features,
    ...(graphStorage !== undefined ? { graph: makeGraph } : {}),
    ...(forget !== undefined ? { forget } : {}),
    ...(exportAll !== undefined ? { export: exportAll } : {}),
    ...(putConversation !== undefined ? { putConversation } : {}),
    ...(recall !== undefined ? { recall } : {}),
    ...(removeConversation !== undefined ? { removeConversation } : {}),
  };
  return Object.freeze(memory);
}

const INFO_STEP = Object.freeze({
  id: 'info',
  title: 'Built-in memory',
  help: "Memory is kept in this receptionist's own file on this machine. There is nothing to set.",
  fields: Object.freeze([]),
});

const descriptor: AdapterDescriptor<'memory'> = {
  descriptorVersion: 1,
  id: MEMORY_BUILTIN_ID,
  capability: 'memory',
  title: 'Built-in memory',
  summary: "Keeps what a receptionist remembers in that receptionist's own file.",
  firstParty: true,
  needsStorage: true,
  settingsVersion: 1,
  settingsSchema: z.object({}).strict(),
  secrets: Object.freeze([]),
  wizardSteps: Object.freeze([INFO_STEP]),
  doctor: async () => [{ level: 'ok', message: `${MEMORY_BUILTIN_ID} keeps memory in the receptionist's own file` }],
  create: async (scope) => {
    if (scope.storage === undefined)
      throw new Error(`${MEMORY_BUILTIN_ID} needs adapter storage, and the host gave none`);
    return createBuiltinMemory(scope.storage);
  },
};

/** The built-in memory adapter: no settings, no secrets, storage in the scope's own file. */
export const memoryBuiltin: AdapterDescriptor<'memory'> = Object.freeze(descriptor);
