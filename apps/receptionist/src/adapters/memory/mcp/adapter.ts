// `memory.mcp` adapter (D18, D33, M5-07): adapts any MCP memory server speaking the reference
// knowledge-graph tools behind Cardea's `MemoryCapability` contract.
//
// Trust & scoping rules:
// - Every entity name is prefixed with `<scopeId>/`; entities outside this prefix are ignored.
// - Everything read back is strictly parsed; malformed envelopes are treated as absent and private.
// - `public()` always returns an empty reader: public knowledge stays in Cardea's own database.
// - Outages never break a call: reads return nothing and up to 100 writes are queued in `adapter_kv`.
import {
  type ContactRef,
  type ConversationRecordInput,
  type ExportRecord,
  type ForgetReport,
  type KnowledgeEdge,
  type KnowledgeGraph,
  type KnowledgeKey,
  type KnowledgeKeyKind,
  type KnowledgeNode,
  type KnowledgeNodeInput,
  type KnowledgePropValue,
  type MemoryCapability,
  type MemoryEntry,
  type MemoryFeatures,
  type MemoryGetOptions,
  type MemoryProvenance,
  type MemoryPutOptions,
  MemoryRefusedError,
  type MemoryVisibility,
  type MemoryWriter,
  mayHoldPrivate,
  type RecallOptions,
  type RecallPassage,
  type ScopeStorage,
  type SearchHit,
} from '@cardea/conversation';
import { conversationTexts, type PublicKnowledgeReader, writerProvenance } from '@cardea/conversation/public';
import type { McpEntity, McpGraphData, McpRelation, ReferenceMemoryTool } from './bundled-server.js';
import {
  MCP_DEFAULT_TIMEOUT_MS,
  MCP_MAX_ENTITIES_PER_CALL,
  type McpClientHandle,
  McpResultTooLargeError,
} from './client.js';
import { CONVERSATION_TOOLS, type ConversationDelete, type ConversationTool, readPassages } from './conversations.js';

const MEMORY_KEY_MAX_CHARS = 256;

export const MCP_WRITE_QUEUE_MAX = 100;
export const MCP_QUEUE_STORAGE_KEY = 'mcp_write_queue';
export const MCP_DROPPED_STORAGE_KEY = 'mcp_write_dropped';

/** A tool the adapter calls, under the name Cardea gives it. */
type McpTool = ReferenceMemoryTool | ConversationTool;
export type McpToolMap = Partial<Record<McpTool, string>>;

export interface McpAuditEvent {
  readonly kind: 'outage' | 'queue_drop' | 'oversized';
  readonly operation?: string;
  readonly queued?: number;
  readonly dropped?: number;
  readonly bytes?: number;
}

export interface McpMemoryAdapterOptions {
  readonly scopeId: string;
  readonly client: McpClientHandle;
  readonly tools: readonly string[];
  readonly toolMap?: McpToolMap;
  readonly storage?: ScopeStorage;
  readonly timeoutMs?: number;
  readonly onAudit?: (event: McpAuditEvent) => void;
}

export interface McpMemoryInstance extends MemoryCapability {
  /** Drains any queued writes in FIFO order. Returns the number of writes delivered. */
  flushQueue(): Promise<number>;
  /** Current queue and drop counters persisted in `adapter_kv`. */
  queueStats(): Promise<{ readonly queued: number; readonly dropped: number }>;
  /** Stops the underlying MCP client/process. */
  close(): Promise<void>;
  /** The same, under the name the resolver calls when the adapter is replaced or the process is done with it. */
  dispose(): Promise<void>;
}

interface QueuedWrite {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

interface KvEnvelope {
  readonly v: 1;
  readonly value: unknown;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly contactId?: string;
}

interface NodeEnvelope {
  readonly v: 1;
  readonly kind: string;
  readonly title: string;
  readonly body?: string;
  readonly props: Record<string, KnowledgePropValue>;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
  readonly contactId?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly keys?: KnowledgeKey[];
}

interface EdgeEnvelope {
  readonly v: 1;
  readonly rel: string;
  readonly valid_from?: string;
  readonly valid_to?: string;
  readonly visibility: MemoryVisibility;
  readonly provenance: MemoryProvenance;
}

function readVisibility(stored: unknown): MemoryVisibility {
  return stored === 'public' ? 'public' : 'private';
}

function readProvenance(stored: unknown): MemoryProvenance {
  return stored === 'operator' || stored === 'transcript' || stored === 'summary' ? stored : 'external';
}

function checkKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.length > MEMORY_KEY_MAX_CHARS) {
    throw new TypeError(`a memory key must be a string of 1 to ${MEMORY_KEY_MAX_CHARS} characters`);
  }
}

function contactIdOf(contact: ContactRef | undefined): string | undefined {
  if (contact === undefined) return undefined;
  if (typeof contact.contactId !== 'string' || contact.contactId.length === 0) {
    throw new TypeError('a contact needs a contact id');
  }
  return contact.contactId;
}

function checkPut(
  key: string,
  value: unknown,
  opts: MemoryPutOptions = {},
): { json: string; contactId: string | undefined; visibility: MemoryVisibility; provenance: MemoryProvenance } {
  checkKey(key);
  const json = JSON.stringify(value);
  if (typeof json !== 'string') throw new TypeError('a memory value must be JSON data');
  const visibility = readVisibility(opts.visibility ?? 'private');
  const provenance = readProvenance(opts.provenance);
  const contactId = contactIdOf(opts.contact);
  if (contactId !== undefined) {
    if (visibility === 'public') throw new MemoryRefusedError('public_contact');
    if (!mayHoldPrivate(opts.contact)) throw new MemoryRefusedError('assurance');
  }
  return { json, contactId, visibility, provenance };
}

/** Resolves a tool name through `toolMap`, returning the configured server tool name. */
export function resolveToolName(tool: McpTool, toolMap?: McpToolMap): string {
  return toolMap?.[tool] ?? tool;
}

/** Computes `MemoryFeatures` from the tool names listed by an MCP server. */
export function detectMcpFeatures(listedTools: readonly string[], toolMap?: McpToolMap): MemoryFeatures {
  const available = new Set(listedTools);
  const has = (t: McpTool) => available.has(resolveToolName(t, toolMap));

  const graph =
    has('create_entities') &&
    has('create_relations') &&
    has('add_observations') &&
    has('delete_entities') &&
    has('delete_relations') &&
    has('read_graph') &&
    has('search_nodes') &&
    has('open_nodes');

  const search = has('search_nodes');
  const erase = has('delete_entities') && (has('read_graph') || has('open_nodes'));
  const exportFeat = has('read_graph');

  return {
    graph,
    search,
    erase,
    export: exportFeat,
    ...(CONVERSATION_TOOLS.every(has) ? { conversations: true } : {}),
  };
}

function kvEntityName(scopeId: string, contactId: string | undefined, key: string): string {
  return `${scopeId}/kv/${contactId ?? '-'}/${key}`;
}

function nodeEntityName(scopeId: string, nodeId: string): string {
  return `${scopeId}/${nodeId}`;
}

function parseKvEnvelope(raw: string, isContact: boolean): KvEnvelope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || !('value' in obj)) return undefined;
  return {
    v: 1,
    value: obj.value,
    visibility: isContact ? 'private' : readVisibility(obj.visibility),
    provenance: readProvenance(obj.provenance),
    ...(typeof obj.contactId === 'string' ? { contactId: obj.contactId } : {}),
  };
}

function isPropValue(v: unknown): v is KnowledgePropValue {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null;
}

function parseNodeEnvelope(id: string, raw: string): { node: KnowledgeNode; keys: KnowledgeKey[] } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return undefined;
  if (typeof obj.kind !== 'string' || typeof obj.title !== 'string') return undefined;
  if (typeof obj.created_at !== 'string' || typeof obj.updated_at !== 'string') return undefined;

  const props: Record<string, KnowledgePropValue> = {};
  if (typeof obj.props === 'object' && obj.props !== null && !Array.isArray(obj.props)) {
    for (const [k, v] of Object.entries(obj.props as Record<string, unknown>)) {
      if (isPropValue(v)) props[k] = v;
    }
  }

  const keys: KnowledgeKey[] = [];
  if (Array.isArray(obj.keys)) {
    for (const item of obj.keys) {
      if (
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).kind === 'string' &&
        typeof (item as Record<string, unknown>).value === 'string'
      ) {
        const k = (item as Record<string, unknown>).kind;
        if (k === 'email' || k === 'phone' || k === 'domain' || k === 'name') {
          keys.push({ kind: k, value: (item as Record<string, unknown>).value as string });
        }
      }
    }
  }

  const node: KnowledgeNode = {
    id,
    kind: obj.kind,
    title: obj.title,
    ...(typeof obj.body === 'string' ? { body: obj.body } : {}),
    props,
    visibility: readVisibility(obj.visibility),
    provenance: readProvenance(obj.provenance),
    ...(typeof obj.contactId === 'string' ? { contactId: obj.contactId } : {}),
    created_at: obj.created_at,
    updated_at: obj.updated_at,
  };
  return { node, keys };
}

function encodeEdgeRelation(edge: KnowledgeEdge): string {
  const env: EdgeEnvelope = {
    v: 1,
    rel: edge.rel,
    ...(edge.valid_from !== undefined ? { valid_from: edge.valid_from } : {}),
    ...(edge.valid_to !== undefined ? { valid_to: edge.valid_to } : {}),
    visibility: readVisibility(edge.visibility),
    provenance: readProvenance(edge.provenance),
  };
  return JSON.stringify(env);
}

function parseEdgeRelation(from: string, to: string, relationType: string): KnowledgeEdge {
  try {
    const parsed = JSON.parse(relationType) as Record<string, unknown>;
    if (typeof parsed === 'object' && parsed !== null && parsed.v === 1 && typeof parsed.rel === 'string') {
      return {
        from,
        to,
        rel: parsed.rel,
        ...(typeof parsed.valid_from === 'string' ? { valid_from: parsed.valid_from } : {}),
        ...(typeof parsed.valid_to === 'string' ? { valid_to: parsed.valid_to } : {}),
        visibility: readVisibility(parsed.visibility),
        provenance: readProvenance(parsed.provenance),
      };
    }
  } catch {
    // Plain relationType string from a generic server.
  }
  return {
    from,
    to,
    rel: relationType,
    visibility: 'private',
    provenance: 'external',
  };
}

function parseGraphPayload(text: string, scopePrefix: string): { entities: McpEntity[]; relations: McpRelation[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { entities: [], relations: [] };
  }
  if (typeof parsed !== 'object' || parsed === null) return { entities: [], relations: [] };
  const obj = parsed as Partial<McpGraphData>;
  const rawEntities = Array.isArray(obj.entities) ? obj.entities : [];
  const rawRelations = Array.isArray(obj.relations) ? obj.relations : [];

  const entities: McpEntity[] = [];
  for (const e of rawEntities) {
    if (entities.length >= MCP_MAX_ENTITIES_PER_CALL) break;
    if (
      typeof e === 'object' &&
      e !== null &&
      typeof e.name === 'string' &&
      e.name.startsWith(scopePrefix) &&
      Array.isArray(e.observations)
    ) {
      entities.push({
        name: e.name,
        entityType: typeof e.entityType === 'string' ? e.entityType : 'unknown',
        observations: e.observations.filter((o): o is string => typeof o === 'string'),
      });
    }
  }

  const relations: McpRelation[] = [];
  for (const r of rawRelations) {
    if (
      typeof r === 'object' &&
      r !== null &&
      typeof r.from === 'string' &&
      typeof r.to === 'string' &&
      typeof r.relationType === 'string' &&
      r.from.startsWith(scopePrefix) &&
      r.to.startsWith(scopePrefix)
    ) {
      relations.push({ from: r.from, to: r.to, relationType: r.relationType });
    }
  }

  return { entities, relations };
}

/** Reads persisted queue & drop counts from `ScopeStorage` (used by both the adapter and `doctor`). */
export async function readMcpQueueStats(
  storage: ScopeStorage | undefined,
): Promise<{ readonly queued: number; readonly dropped: number }> {
  if (storage === undefined) return { queued: 0, dropped: 0 };
  const rawQueue = await storage.get(MCP_QUEUE_STORAGE_KEY);
  const rawDropped = await storage.get(MCP_DROPPED_STORAGE_KEY);
  let queued = 0;
  if (rawQueue !== undefined) {
    try {
      const arr = JSON.parse(rawQueue);
      if (Array.isArray(arr)) queued = arr.length;
    } catch {
      queued = 0;
    }
  }
  const dropped = rawDropped !== undefined ? Math.max(0, Number.parseInt(rawDropped, 10) || 0) : 0;
  return { queued, dropped };
}

/** Creates a `MemoryCapability` instance backed by an MCP memory server. */
export function createMcpMemoryAdapter(opts: McpMemoryAdapterOptions): McpMemoryInstance {
  const { scopeId, client, toolMap, storage, onAudit } = opts;
  const timeoutMs = opts.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
  const scopePrefix = `${scopeId}/`;
  const kvPrefix = `${scopeId}/kv/`;
  const features = detectMcpFeatures(opts.tools, toolMap);
  const tool = (t: McpTool) => resolveToolName(t, toolMap);

  let inOutage = false;

  async function loadQueue(): Promise<QueuedWrite[]> {
    if (storage === undefined) return [];
    const raw = await storage.get(MCP_QUEUE_STORAGE_KEY);
    if (raw === undefined) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as QueuedWrite[]) : [];
    } catch {
      return [];
    }
  }

  async function saveQueue(queue: readonly QueuedWrite[]): Promise<void> {
    if (storage === undefined) return;
    await storage.set(MCP_QUEUE_STORAGE_KEY, JSON.stringify(queue));
  }

  async function incrementDropped(): Promise<number> {
    if (storage === undefined) return 1;
    const raw = await storage.get(MCP_DROPPED_STORAGE_KEY);
    const next = (raw !== undefined ? Number.parseInt(raw, 10) || 0 : 0) + 1;
    await storage.set(MCP_DROPPED_STORAGE_KEY, String(next));
    return next;
  }

  async function enqueueWrite(write: QueuedWrite): Promise<void> {
    if (storage === undefined) return;
    const queue = await loadQueue();
    queue.push(write);
    if (queue.length > MCP_WRITE_QUEUE_MAX) {
      queue.shift();
      const dropped = await incrementDropped();
      await saveQueue(queue);
      onAudit?.({ kind: 'queue_drop', queued: queue.length, dropped });
    } else {
      await saveQueue(queue);
    }
  }

  async function flushQueue(): Promise<number> {
    if (storage === undefined) return 0;
    const queue = await loadQueue();
    if (queue.length === 0) return 0;
    let delivered = 0;
    while (queue.length > 0) {
      const next = queue[0]!;
      try {
        const res = await client.callTool(next.tool, next.args, timeoutMs);
        if (res.isError) break;
        queue.shift();
        delivered++;
      } catch {
        break;
      }
    }
    await saveQueue(queue);
    if (delivered > 0 && queue.length === 0) {
      inOutage = false;
    }
    return delivered;
  }

  async function callWrite(toolName: string, args: Record<string, unknown>, operation: string): Promise<void> {
    await flushQueue();
    try {
      const res = await client.callTool(toolName, args, timeoutMs);
      if (res.isError) {
        throw new Error('MCP server returned tool error');
      }
      inOutage = false;
    } catch (err) {
      if (err instanceof McpResultTooLargeError) {
        onAudit?.({ kind: 'oversized', operation, bytes: err.bytes });
        return;
      }
      if (!inOutage) {
        inOutage = true;
        onAudit?.({ kind: 'outage', operation });
      }
      await enqueueWrite({ tool: toolName, args });
    }
  }

  async function callRead(
    toolName: string,
    args: Record<string, unknown>,
    operation: string,
  ): Promise<{ entities: McpEntity[]; relations: McpRelation[] } | undefined> {
    await flushQueue();
    try {
      const res = await client.callTool(toolName, args, timeoutMs);
      if (res.isError) {
        throw new Error('MCP server returned tool error');
      }
      inOutage = false;
      return parseGraphPayload(res.text, scopePrefix);
    } catch (err) {
      if (err instanceof McpResultTooLargeError) {
        onAudit?.({ kind: 'oversized', operation, bytes: err.bytes });
        return undefined;
      }
      if (!inOutage) {
        inOutage = true;
        onAudit?.({ kind: 'outage', operation });
      }
      return undefined;
    }
  }

  const publicReader: PublicKnowledgeReader = Object.freeze({
    list: async () => [],
    get: async () => undefined,
    ...(features.search ? { search: async () => [] } : {}),
  });

  async function entry(key: string, opts: MemoryGetOptions = {}): Promise<MemoryEntry | undefined> {
    checkKey(key);
    const contactId = contactIdOf(opts.contact);
    if (contactId !== undefined && !mayHoldPrivate(opts.contact)) {
      return undefined;
    }
    const name = kvEntityName(scopeId, contactId, key);
    const data = await callRead(tool('open_nodes'), { names: [name] }, 'mcp.entry');
    if (data === undefined) return undefined;
    const entity = data.entities.find((e) => e.name === name);
    if (entity === undefined || entity.observations.length === 0) return undefined;
    const env = parseKvEnvelope(entity.observations[0]!, contactId !== undefined);
    if (env === undefined) return undefined;
    return {
      value: env.value,
      visibility: env.visibility,
      provenance: env.provenance,
    };
  }

  async function get(key: string, opts?: MemoryGetOptions): Promise<unknown | undefined> {
    return (await entry(key, opts))?.value;
  }

  async function put(key: string, value: unknown, opts: MemoryPutOptions = {}): Promise<void> {
    const checked = checkPut(key, value, opts);
    const name = kvEntityName(scopeId, checked.contactId, key);
    const env: KvEnvelope = {
      v: 1,
      value: JSON.parse(checked.json),
      visibility: checked.visibility,
      provenance: checked.provenance,
      ...(checked.contactId !== undefined ? { contactId: checked.contactId } : {}),
    };
    await callWrite(
      tool('create_entities'),
      {
        entities: [{ name, entityType: 'cardea_kv', observations: [JSON.stringify(env)] }],
      },
      'mcp.put',
    );
  }

  async function putForContact(contactId: string, key: string, value: string): Promise<void> {
    if (typeof contactId !== 'string' || contactId.length === 0) {
      throw new TypeError('a contact needs a contact id');
    }
    checkKey(key);
    if (typeof value !== 'string') {
      throw new TypeError('putForContact value must be a string');
    }
    const name = kvEntityName(scopeId, contactId, key);
    const env: KvEnvelope = {
      v: 1,
      value,
      visibility: 'private',
      provenance: 'operator',
      contactId,
    };
    await callWrite(
      tool('create_entities'),
      {
        entities: [{ name, entityType: 'cardea_kv', observations: [JSON.stringify(env)] }],
      },
      'mcp.putForContact',
    );
  }

  function buildGraph(writer: MemoryWriter): KnowledgeGraph {
    const stampedProvenance = writerProvenance(writer);

    async function loadAllNodes(): Promise<Map<string, { node: KnowledgeNode; keys: KnowledgeKey[] }>> {
      const data = await callRead(tool('read_graph'), {}, 'graph.read');
      const map = new Map<string, { node: KnowledgeNode; keys: KnowledgeKey[] }>();
      if (data === undefined) return map;
      for (const e of data.entities) {
        if (e.name.startsWith(kvPrefix)) continue;
        const id = e.name.slice(scopePrefix.length);
        if (id.length === 0 || e.observations.length === 0) continue;
        const parsed = parseNodeEnvelope(id, e.observations[0]!);
        if (parsed !== undefined) map.set(id, parsed);
      }
      return map;
    }

    async function loadNodeEntry(id: string): Promise<{ node: KnowledgeNode; keys: KnowledgeKey[] } | undefined> {
      const name = nodeEntityName(scopeId, id);
      const data = await callRead(tool('open_nodes'), { names: [name] }, 'graph.getNode');
      if (data === undefined) return undefined;
      const e = data.entities.find((item) => item.name === name);
      if (e === undefined || e.observations.length === 0) return undefined;
      return parseNodeEnvelope(id, e.observations[0]!);
    }

    return {
      async upsertNode(input: KnowledgeNodeInput): Promise<KnowledgeNode> {
        const existing = await loadNodeEntry(input.id);
        const now = new Date().toISOString();
        const node: KnowledgeNode = {
          id: input.id,
          kind: input.kind,
          title: input.title,
          ...(input.body !== undefined ? { body: input.body } : {}),
          props: { ...(input.props ?? {}) },
          visibility: readVisibility(input.visibility ?? 'private'),
          provenance: stampedProvenance,
          ...(input.contactId !== undefined ? { contactId: input.contactId } : {}),
          created_at: existing?.node.created_at ?? now,
          updated_at: now,
        };
        const env: NodeEnvelope = {
          v: 1,
          kind: node.kind,
          title: node.title,
          ...(node.body !== undefined ? { body: node.body } : {}),
          props: { ...node.props },
          visibility: node.visibility,
          provenance: node.provenance,
          ...(node.contactId !== undefined ? { contactId: node.contactId } : {}),
          created_at: node.created_at,
          updated_at: node.updated_at,
          ...(existing?.keys !== undefined && existing.keys.length > 0 ? { keys: existing.keys } : {}),
        };
        await callWrite(
          tool('create_entities'),
          {
            entities: [
              {
                name: nodeEntityName(scopeId, node.id),
                entityType: node.kind,
                observations: [JSON.stringify(env)],
              },
            ],
          },
          'graph.upsertNode',
        );
        return node;
      },

      async getNode(id: string): Promise<KnowledgeNode | undefined> {
        return (await loadNodeEntry(id))?.node;
      },

      async removeNode(id: string): Promise<boolean> {
        const existing = await loadNodeEntry(id);
        if (existing === undefined) return false;
        await callWrite(tool('delete_entities'), { entityNames: [nodeEntityName(scopeId, id)] }, 'graph.removeNode');
        return true;
      },

      async listNodes(listOpts?: { kind?: string; limit?: number; after?: string }): Promise<readonly KnowledgeNode[]> {
        const map = await loadAllNodes();
        let nodes = [...map.values()].map((v) => v.node);
        if (listOpts?.kind !== undefined) {
          nodes = nodes.filter((n) => n.kind === listOpts.kind);
        }
        nodes.sort((a, b) => a.id.localeCompare(b.id));
        if (listOpts?.after !== undefined) {
          nodes = nodes.filter((n) => n.id > listOpts.after!);
        }
        if (listOpts?.limit !== undefined) {
          nodes = nodes.slice(0, Math.max(0, listOpts.limit));
        }
        return nodes;
      },

      async setKeys(id: string, keys: readonly KnowledgeKey[]): Promise<void> {
        const existing = await loadNodeEntry(id);
        if (existing === undefined) return;
        const env: NodeEnvelope = {
          v: 1,
          kind: existing.node.kind,
          title: existing.node.title,
          ...(existing.node.body !== undefined ? { body: existing.node.body } : {}),
          props: { ...existing.node.props },
          visibility: existing.node.visibility,
          provenance: existing.node.provenance,
          ...(existing.node.contactId !== undefined ? { contactId: existing.node.contactId } : {}),
          created_at: existing.node.created_at,
          updated_at: new Date().toISOString(),
          keys: keys.map((k) => ({ kind: k.kind, value: k.value.trim().toLowerCase() })),
        };
        await callWrite(
          tool('create_entities'),
          {
            entities: [
              {
                name: nodeEntityName(scopeId, id),
                entityType: existing.node.kind,
                observations: [JSON.stringify(env)],
              },
            ],
          },
          'graph.setKeys',
        );
      },

      async lookup(kind: KnowledgeKeyKind, value: string): Promise<readonly KnowledgeNode[]> {
        const needle = value.trim().toLowerCase();
        const map = await loadAllNodes();
        const matches: KnowledgeNode[] = [];
        for (const { node, keys } of map.values()) {
          if (keys.some((k) => k.kind === kind && k.value.trim().toLowerCase() === needle)) {
            matches.push(node);
          }
        }
        return matches;
      },

      async link(edge: KnowledgeEdge): Promise<void> {
        const stamped: KnowledgeEdge = {
          ...edge,
          visibility: readVisibility(edge.visibility),
          provenance: stampedProvenance,
        };
        await callWrite(
          tool('create_relations'),
          {
            relations: [
              {
                from: nodeEntityName(scopeId, stamped.from),
                to: nodeEntityName(scopeId, stamped.to),
                relationType: encodeEdgeRelation(stamped),
              },
            ],
          },
          'graph.link',
        );
      },

      async unlink(from: string, to: string, rel: string): Promise<boolean> {
        const data = await callRead(tool('read_graph'), {}, 'graph.unlink');
        if (data === undefined) return false;
        const fromName = nodeEntityName(scopeId, from);
        const toName = nodeEntityName(scopeId, to);
        const toDelete = data.relations.filter((r) => {
          if (r.from !== fromName || r.to !== toName) return false;
          const parsed = parseEdgeRelation(from, to, r.relationType);
          return parsed.rel === rel;
        });
        if (toDelete.length === 0) return false;
        await callWrite(tool('delete_relations'), { relations: toDelete }, 'graph.unlink');
        return true;
      },

      async neighbours(
        id: string,
        nOpts?: { rel?: string; depth?: 1 | 2 | 3; at?: string },
      ): Promise<readonly KnowledgeNode[]> {
        const data = await callRead(tool('read_graph'), {}, 'graph.neighbours');
        if (data === undefined) return [];
        const nodes = new Map<string, KnowledgeNode>();
        for (const e of data.entities) {
          if (e.name.startsWith(kvPrefix)) continue;
          const nodeId = e.name.slice(scopePrefix.length);
          if (nodeId.length === 0 || e.observations.length === 0) continue;
          const parsed = parseNodeEnvelope(nodeId, e.observations[0]!);
          if (parsed !== undefined) nodes.set(nodeId, parsed.node);
        }
        const edges = data.relations
          .filter((r) => !r.from.startsWith(kvPrefix) && !r.to.startsWith(kvPrefix))
          .map((r) =>
            parseEdgeRelation(r.from.slice(scopePrefix.length), r.to.slice(scopePrefix.length), r.relationType),
          )
          .filter((e) => {
            if (nOpts?.rel !== undefined && e.rel !== nOpts.rel) return false;
            if (nOpts?.at !== undefined) {
              if (e.valid_from !== undefined && e.valid_from > nOpts.at) return false;
              if (e.valid_to !== undefined && e.valid_to < nOpts.at) return false;
            }
            return true;
          });

        const maxDepth = nOpts?.depth ?? 1;
        const visited = new Set<string>([id]);
        let frontier = new Set<string>([id]);
        const result: KnowledgeNode[] = [];

        for (let d = 0; d < maxDepth && frontier.size > 0; d++) {
          const next = new Set<string>();
          for (const current of frontier) {
            for (const edge of edges) {
              const target = edge.from === current ? edge.to : undefined;
              if (target !== undefined && !visited.has(target)) {
                visited.add(target);
                next.add(target);
                const node = nodes.get(target);
                if (node !== undefined) result.push(node);
              }
            }
          }
          frontier = next;
        }
        return result;
      },

      async search(
        query: string,
        sOpts?: { kinds?: readonly string[]; limit?: number },
      ): Promise<readonly SearchHit[]> {
        const data = await callRead(tool('search_nodes'), { query }, 'graph.search');
        if (data === undefined) return [];
        const hits: SearchHit[] = [];
        for (const e of data.entities) {
          if (e.name.startsWith(kvPrefix)) continue;
          const id = e.name.slice(scopePrefix.length);
          if (id.length === 0 || e.observations.length === 0) continue;
          const parsed = parseNodeEnvelope(id, e.observations[0]!);
          if (parsed === undefined) continue;
          if (sOpts?.kinds !== undefined && !sOpts.kinds.includes(parsed.node.kind)) continue;
          hits.push({
            node: parsed.node,
            score: 1,
            ...(parsed.node.body !== undefined ? { snippet: parsed.node.body.slice(0, 160) } : {}),
          });
        }
        return sOpts?.limit !== undefined ? hits.slice(0, Math.max(0, sOpts.limit)) : hits;
      },
    };
  }

  /**
   * Keeps one conversation. Unlike `put` it is not queued while the server is down: the caller is told, and
   * the words stay only where they already are until it is tried again.
   */
  async function putConversation(contact: ContactRef, input: ConversationRecordInput): Promise<void> {
    const contactId = contactIdOf(contact);
    if (contactId === undefined || !mayHoldPrivate(contact)) throw new MemoryRefusedError('assurance');
    await flushQueue(); // An erase that waits comes first.
    const { text, spoken } = conversationTexts(input.turns);
    const res = await client.callTool(
      tool('put_conversation'),
      { scope: scopeId, contact: contactId, id: input.conversationId, day: input.startedAt.slice(0, 10), text, spoken },
      timeoutMs,
    );
    if (res.isError) throw new Error('the MCP memory server did not keep the conversation');
  }

  /** Throws when the server does not answer, so the host can say that nothing was searched. */
  async function recall(
    contact: ContactRef,
    query: string,
    opts: RecallOptions = {},
  ): Promise<readonly RecallPassage[]> {
    const contactId = contactIdOf(contact);
    if (contactId === undefined || !mayHoldPrivate(contact) || query.trim() === '' || opts.limit === 0) return [];
    await flushQueue();
    const owner = { scope: scopeId, contact: contactId };
    const res = await client.callTool(
      tool('search_conversations'),
      {
        ...owner,
        query,
        ...(opts.limit === undefined ? {} : { limit: opts.limit }),
        ...(opts.excludeConversation === undefined ? {} : { exclude: opts.excludeConversation }),
      },
      timeoutMs,
    );
    if (res.isError) throw new Error('the MCP memory server could not search');
    return readPassages(res.text, owner)
      .filter(({ id }) => id !== opts.excludeConversation)
      .map(({ id, day, text }) => ({ conversationId: id, day, text }));
  }

  /** Deletes now, or first thing when the server is back. Returns how many went, 0 when it waits. */
  async function deleteConversations(which: Omit<ConversationDelete, 'scope'>): Promise<number> {
    const args = { scope: scopeId, ...which };
    await flushQueue();
    try {
      const res = await client.callTool(tool('delete_conversations'), args, timeoutMs);
      if (res.isError) throw new Error('MCP server returned tool error');
      const deleted = (JSON.parse(res.text) as { deleted?: unknown }).deleted;
      return typeof deleted === 'number' ? deleted : 0;
    } catch {
      await enqueueWrite({ tool: tool('delete_conversations'), args });
      return 0;
    }
  }

  async function forget(contactId: string): Promise<ForgetReport> {
    const conversationsRemoved =
      features.conversations === true ? await deleteConversations({ contact: contactId }) : 0;
    const report = await forgetRecords(contactId);
    return features.conversations === true ? { ...report, conversationsRemoved } : report;
  }

  async function forgetRecords(contactId: string): Promise<ForgetReport> {
    const data = await callRead(tool('read_graph'), {}, 'mcp.forget');
    if (data === undefined) {
      return { contactId, nodesRemoved: 0, keysRemoved: 0, edgesRemoved: 0, recordsRemoved: 0 };
    }
    const contactKvPrefix = `${kvPrefix}${contactId}/`;
    const entitiesToDelete: string[] = [];
    let nodesRemoved = 0;
    let keysRemoved = 0;
    let recordsRemoved = 0;

    for (const e of data.entities) {
      if (e.name.startsWith(contactKvPrefix)) {
        entitiesToDelete.push(e.name);
        recordsRemoved++;
        continue;
      }
      if (!e.name.startsWith(kvPrefix) && e.observations.length > 0) {
        const id = e.name.slice(scopePrefix.length);
        const parsed = parseNodeEnvelope(id, e.observations[0]!);
        if (parsed !== undefined && parsed.node.contactId === contactId) {
          entitiesToDelete.push(e.name);
          nodesRemoved++;
          keysRemoved += parsed.keys.length;
        }
      }
    }

    const deleteSet = new Set(entitiesToDelete);
    const edgesRemoved = data.relations.filter((r) => deleteSet.has(r.from) || deleteSet.has(r.to)).length;

    if (entitiesToDelete.length > 0) {
      await callWrite(tool('delete_entities'), { entityNames: entitiesToDelete }, 'mcp.forget');
    }

    return { contactId, nodesRemoved, keysRemoved, edgesRemoved, recordsRemoved };
  }

  async function* exportRecords(): AsyncIterable<ExportRecord> {
    const data = await callRead(tool('read_graph'), {}, 'mcp.export');
    if (data === undefined) return;
    for (const e of data.entities) {
      if (e.name.startsWith(kvPrefix)) continue;
      const id = e.name.slice(scopePrefix.length);
      if (id.length === 0 || e.observations.length === 0) continue;
      const parsed = parseNodeEnvelope(id, e.observations[0]!);
      if (parsed === undefined) continue;
      yield { type: 'node', node: parsed.node };
      for (const k of parsed.keys) {
        yield { type: 'key', nodeId: parsed.node.id, kind: k.kind, value: k.value };
      }
    }
    for (const r of data.relations) {
      if (r.from.startsWith(kvPrefix) || r.to.startsWith(kvPrefix)) continue;
      yield {
        type: 'edge',
        edge: parseEdgeRelation(r.from.slice(scopePrefix.length), r.to.slice(scopePrefix.length), r.relationType),
      };
    }
  }

  const instance: McpMemoryInstance = {
    put,
    get,
    entry,
    putForContact,
    public: () => publicReader,
    features: () => ({ ...features }),
    ...(features.graph ? { graph: buildGraph } : {}),
    ...(features.erase ? { forget } : {}),
    ...(features.export ? { export: exportRecords } : {}),
    ...(features.conversations === true
      ? { putConversation, recall, removeConversation: async (id: string) => (await deleteConversations({ id })) > 0 }
      : {}),
    flushQueue,
    queueStats: () => readMcpQueueStats(storage),
    close: () => client.close(),
    dispose: () => client.close(),
  };

  return instance;
}
