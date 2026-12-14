// Bundled file-backed MCP memory server (D45, M5-07).
// Speaks MCP JSON-RPC 2.0 over newline-delimited stdio with the eight reference knowledge-graph
// tools: create_entities, create_relations, add_observations, delete_entities, delete_relations,
// read_graph, search_nodes, open_nodes, and the three for earlier conversations (conversations.ts).
// Stores everything in one JSON file (or in memory if no path).
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  type ConversationDelete,
  type ConversationSearch,
  isConversation,
  type McpConversation,
  searchConversations,
} from './conversations.js';

export interface McpEntity {
  name: string;
  entityType: string;
  observations: string[];
}

export interface McpRelation {
  from: string;
  to: string;
  relationType: string;
}

export interface McpGraphData {
  entities: McpEntity[];
  relations: McpRelation[];
}

export const REFERENCE_MEMORY_TOOLS = [
  'create_entities',
  'create_relations',
  'add_observations',
  'delete_entities',
  'delete_relations',
  'read_graph',
  'search_nodes',
  'open_nodes',
] as const;

export type ReferenceMemoryTool = (typeof REFERENCE_MEMORY_TOOLS)[number];

export interface BundledMemoryStore {
  createEntities(entities: readonly McpEntity[]): McpEntity[];
  createRelations(relations: readonly McpRelation[]): McpRelation[];
  addObservations(observations: readonly { entityName: string; contents: readonly string[] }[]): {
    entityName: string;
    addedObservations: string[];
  }[];
  deleteEntities(entityNames: readonly string[]): void;
  deleteRelations(relations: readonly McpRelation[]): void;
  readGraph(): McpGraphData;
  searchNodes(query: string): McpGraphData;
  openNodes(names: readonly string[]): McpGraphData;
  /** Keeps one conversation, in place of one with the same scope and id. */
  putConversation(conversation: McpConversation): void;
  searchConversations(search: ConversationSearch): Omit<McpConversation, 'spoken'>[];
  /** Returns how many were deleted. */
  deleteConversations(which: ConversationDelete): number;
}

interface StoredMemory extends McpGraphData {
  conversations: McpConversation[];
}

function loadGraph(filePath: string | undefined): StoredMemory {
  if (filePath === undefined) return { entities: [], relations: [], conversations: [] };
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredMemory>;
    return {
      entities: Array.isArray(parsed.entities) ? parsed.entities : [],
      relations: Array.isArray(parsed.relations) ? parsed.relations : [],
      conversations: Array.isArray(parsed.conversations) ? parsed.conversations.filter(isConversation) : [],
    };
  } catch {
    return { entities: [], relations: [], conversations: [] };
  }
}

function saveGraph(filePath: string | undefined, graph: StoredMemory): void {
  if (filePath === undefined) return;
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(graph), { mode: 0o600 });
  renameSync(tmp, filePath);
}

/** Changes whenever the file was written; the same as before means nobody else wrote it. */
function fileState(filePath: string | undefined): string {
  if (filePath === undefined) return '';
  const found = statSync(filePath, { throwIfNoEntry: false, bigint: true });
  return found === undefined ? '' : `${found.ino}:${found.mtimeNs}:${found.size}`;
}

/** In-memory or single-JSON-file store implementing the eight reference knowledge-graph operations. */
export function createBundledMemoryStore(filePath?: string): BundledMemoryStore {
  let seen = fileState(filePath);
  let graph = loadGraph(filePath);

  const persist = () => {
    saveGraph(filePath, graph);
    seen = fileState(filePath);
  };

  /**
   * Each operation starts from the file as it is now: a command run beside the service has a server of its
   * own on the same file, and the one that wrote last would otherwise take back what the other wrote.
   */
  const current = <T extends BundledMemoryStore>(store: T): T =>
    Object.fromEntries(
      Object.entries(store).map(([name, run]) => [
        name,
        (...args: unknown[]) => {
          if (fileState(filePath) !== seen) {
            seen = fileState(filePath);
            graph = loadGraph(filePath);
          }
          return (run as (...args: unknown[]) => unknown)(...args);
        },
      ]),
    ) as unknown as T;

  return current<BundledMemoryStore>({
    createEntities(entities) {
      const created: McpEntity[] = [];
      for (const incoming of entities) {
        const existing = graph.entities.find((e) => e.name === incoming.name);
        if (existing) {
          existing.entityType = incoming.entityType;
          existing.observations = [...incoming.observations];
          created.push({ ...existing, observations: [...existing.observations] });
        } else {
          const copy: McpEntity = {
            name: incoming.name,
            entityType: incoming.entityType,
            observations: [...incoming.observations],
          };
          graph.entities.push(copy);
          created.push({ ...copy, observations: [...copy.observations] });
        }
      }
      persist();
      return created;
    },

    createRelations(relations) {
      const created: McpRelation[] = [];
      for (const rel of relations) {
        const exists = graph.relations.some(
          (r) => r.from === rel.from && r.to === rel.to && r.relationType === rel.relationType,
        );
        if (!exists) {
          const copy: McpRelation = { from: rel.from, to: rel.to, relationType: rel.relationType };
          graph.relations.push(copy);
          created.push({ ...copy });
        }
      }
      persist();
      return created;
    },

    addObservations(observations) {
      const results: { entityName: string; addedObservations: string[] }[] = [];
      for (const item of observations) {
        const entity = graph.entities.find((e) => e.name === item.entityName);
        if (!entity) continue;
        const added: string[] = [];
        for (const content of item.contents) {
          if (!entity.observations.includes(content)) {
            entity.observations.push(content);
            added.push(content);
          }
        }
        results.push({ entityName: item.entityName, addedObservations: added });
      }
      persist();
      return results;
    },

    deleteEntities(entityNames) {
      const names = new Set(entityNames);
      graph = {
        ...graph,
        entities: graph.entities.filter((e) => !names.has(e.name)),
        relations: graph.relations.filter((r) => !names.has(r.from) && !names.has(r.to)),
      };
      persist();
    },

    deleteRelations(relations) {
      graph.relations = graph.relations.filter(
        (r) => !relations.some((d) => d.from === r.from && d.to === r.to && d.relationType === r.relationType),
      );
      persist();
    },

    readGraph() {
      return {
        entities: graph.entities.map((e) => ({ ...e, observations: [...e.observations] })),
        relations: graph.relations.map((r) => ({ ...r })),
      };
    },

    searchNodes(query) {
      const q = query.trim().toLowerCase();
      if (q.length === 0) return { entities: [], relations: [] };
      const terms = q.split(/\s+/).filter(Boolean);
      const matched = graph.entities.filter((e) => {
        const hay = `${e.name}\n${e.entityType}\n${e.observations.join('\n')}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
      const names = new Set(matched.map((e) => e.name));
      const relations = graph.relations.filter((r) => names.has(r.from) && names.has(r.to));
      return {
        entities: matched.map((e) => ({ ...e, observations: [...e.observations] })),
        relations: relations.map((r) => ({ ...r })),
      };
    },

    openNodes(names) {
      const set = new Set(names);
      const entities = graph.entities
        .filter((e) => set.has(e.name))
        .map((e) => ({ ...e, observations: [...e.observations] }));
      const relations = graph.relations.filter((r) => set.has(r.from) && set.has(r.to)).map((r) => ({ ...r }));
      return { entities, relations };
    },

    putConversation({ scope, contact, id, day, text, spoken }) {
      graph.conversations = graph.conversations.filter((one) => one.scope !== scope || one.id !== id);
      graph.conversations.push({ scope, contact, id, day, text, spoken });
      persist();
    },

    searchConversations: (search) => searchConversations(graph.conversations, search),

    deleteConversations({ scope, contact, id }) {
      if (contact === undefined && id === undefined) return 0;
      const kept = graph.conversations.filter(
        (one) =>
          one.scope !== scope ||
          (contact !== undefined && one.contact !== contact) ||
          (id !== undefined && one.id !== id),
      );
      const deleted = graph.conversations.length - kept.length;
      graph.conversations = kept;
      if (deleted > 0) persist();
      return deleted;
    },
  });
}

const text = { type: 'string' } as const;

const TOOL_DEFINITIONS = [
  {
    name: 'create_entities',
    description: 'Create or replace entities in the knowledge graph.',
    inputSchema: { type: 'object', properties: { entities: { type: 'array' } }, required: ['entities'] },
  },
  {
    name: 'create_relations',
    description: 'Create relations between entities.',
    inputSchema: { type: 'object', properties: { relations: { type: 'array' } }, required: ['relations'] },
  },
  {
    name: 'add_observations',
    description: 'Add observations to existing entities.',
    inputSchema: { type: 'object', properties: { observations: { type: 'array' } }, required: ['observations'] },
  },
  {
    name: 'delete_entities',
    description: 'Delete entities and their relations.',
    inputSchema: { type: 'object', properties: { entityNames: { type: 'array' } }, required: ['entityNames'] },
  },
  {
    name: 'delete_relations',
    description: 'Delete specific relations.',
    inputSchema: { type: 'object', properties: { relations: { type: 'array' } }, required: ['relations'] },
  },
  {
    name: 'read_graph',
    description: 'Read the entire knowledge graph.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'search_nodes',
    description: 'Search nodes in the knowledge graph.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'open_nodes',
    description: 'Open specific nodes by name.',
    inputSchema: { type: 'object', properties: { names: { type: 'array' } }, required: ['names'] },
  },
  {
    name: 'put_conversation',
    description: 'Keep one conversation of a contact, in place of one with the same id. `spoken` is what is searched.',
    inputSchema: {
      type: 'object',
      properties: { scope: text, contact: text, id: text, day: text, text, spoken: text },
      required: ['scope', 'contact', 'id', 'day', 'text', 'spoken'],
    },
  },
  {
    name: 'search_conversations',
    description: "Search one contact's conversations for a question in plain words, best match first.",
    inputSchema: {
      type: 'object',
      properties: { scope: text, contact: text, query: text, limit: { type: 'integer' }, exclude: text },
      required: ['scope', 'contact', 'query'],
    },
  },
  {
    name: 'delete_conversations',
    description: 'Delete one conversation by its id, or every conversation of a contact.',
    inputSchema: {
      type: 'object',
      properties: { scope: text, contact: text, id: text },
      required: ['scope'],
    },
  },
] as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Handles one MCP JSON-RPC request against `store`. Returns `undefined` for notifications. */
export function handleMemoryRpc(store: BundledMemoryStore, msg: JsonRpcRequest): JsonRpcResponse | undefined {
  if (msg.id === undefined) {
    // Notification (e.g. notifications/initialized): no response.
    return undefined;
  }
  const id = msg.id;
  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'cardea-memory-server', version: '0.1.0' },
      },
    };
  }
  if (msg.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (msg.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } };
  }
  if (msg.method === 'tools/call') {
    const params = msg.params ?? {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (typeof params.arguments === 'object' && params.arguments !== null ? params.arguments : {}) as Record<
      string,
      unknown
    >;
    try {
      let data: unknown;
      switch (name) {
        case 'create_entities':
          data = store.createEntities((Array.isArray(args.entities) ? args.entities : []) as McpEntity[]);
          break;
        case 'create_relations':
          data = store.createRelations((Array.isArray(args.relations) ? args.relations : []) as McpRelation[]);
          break;
        case 'add_observations':
          data = store.addObservations(
            (Array.isArray(args.observations) ? args.observations : []) as {
              entityName: string;
              contents: string[];
            }[],
          );
          break;
        case 'delete_entities':
          store.deleteEntities((Array.isArray(args.entityNames) ? args.entityNames : []) as string[]);
          data = { ok: true };
          break;
        case 'delete_relations':
          store.deleteRelations((Array.isArray(args.relations) ? args.relations : []) as McpRelation[]);
          data = { ok: true };
          break;
        case 'read_graph':
          data = store.readGraph();
          break;
        case 'search_nodes':
          data = store.searchNodes(typeof args.query === 'string' ? args.query : '');
          break;
        case 'open_nodes':
          data = store.openNodes((Array.isArray(args.names) ? args.names : []) as string[]);
          break;
        case 'put_conversation':
          if (!isConversation(args)) throw new Error('put_conversation needs scope, contact, id, day, text and spoken');
          store.putConversation(args);
          data = { ok: true };
          break;
        case 'search_conversations': {
          const { scope, contact, query, limit, exclude } = args;
          if (typeof scope !== 'string' || typeof contact !== 'string' || typeof query !== 'string') {
            throw new Error('search_conversations needs scope, contact and query');
          }
          data = {
            passages: store.searchConversations({
              scope,
              contact,
              query,
              ...(typeof limit === 'number' ? { limit } : {}),
              ...(typeof exclude === 'string' ? { exclude } : {}),
            }),
          };
          break;
        }
        case 'delete_conversations': {
          const { scope, contact, id } = args;
          if (typeof scope !== 'string') throw new Error('delete_conversations needs scope');
          data = {
            deleted: store.deleteConversations({
              scope,
              ...(typeof contact === 'string' ? { contact } : {}),
              ...(typeof id === 'string' ? { id } : {}),
            }),
          };
          break;
        }
        default:
          return {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] },
          };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
}

/** Runs the bundled MCP memory server over newline-delimited stdio until stdin closes. */
export function serveMemoryStdio(opts: { filePath?: string; stdin?: Readable; stdout?: Writable } = {}): Promise<void> {
  const store = createBundledMemoryStore(opts.filePath);
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  return new Promise<void>((resolve) => {
    let buffer = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line.length > 0) {
          try {
            const req = JSON.parse(line) as JsonRpcRequest;
            const res = handleMemoryRpc(store, req);
            if (res !== undefined) {
              stdout.write(`${JSON.stringify(res)}\n`);
            }
          } catch {
            // Ignore malformed JSON-RPC lines.
          }
        }
        nl = buffer.indexOf('\n');
      }
    });
    stdin.on('end', () => resolve());
    stdin.on('close', () => resolve());
  });
}
