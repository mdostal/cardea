// `memory.mnemosyne` adapter (D58, M6-08): adapts an install's Mnemosyne space behind Cardea's
// `MemoryCapability` contract. Each receptionist authenticates with its own key limited to its
// knowledge levels.
//
// Trust & scoping rules:
// - Public knowledge is never sent to Mnemosyne: `public()` always returns an empty reader.
// - Private contact records require `carrier_attested` or `verified` assurance on put and read.
// - Outages never break a call: reads return nothing and writes wait in a persisted queue in
//   `cardea.db` (`adapter_kv`) until Mnemosyne is back.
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
  type MemoryCapability,
  type MemoryEntry,
  type MemoryFeatures,
  type MemoryGetOptions,
  type MemoryProvenance,
  type MemoryPutOptions,
  MemoryRefusedError,
  type MemoryScopeKind,
  type MemoryVisibility,
  type MemoryWriter,
  mayHoldPrivate,
  type RecallOptions,
  type RecallPassage,
  type ScopeStorage,
} from '@cardea/conversation';
import { conversationTexts, type PublicKnowledgeReader, writerProvenance } from '@cardea/conversation/public';
import type { MnemosyneClient, MnemosyneConversationPayload, MnemosyneRecordPayload } from './client.js';

import { bindMemoryLayers, type ScamReader } from './layers.js';

const MEMORY_KEY_MAX_CHARS = 256;

export const MNEMOSYNE_WRITE_QUEUE_MAX = 100;
export const MNEMOSYNE_QUEUE_STORAGE_KEY = 'mnemosyne_write_queue';
export const MNEMOSYNE_DROPPED_STORAGE_KEY = 'mnemosyne_write_dropped';

export interface MnemosyneAuditEvent {
  readonly kind: 'outage' | 'queue_drop';
  readonly operation?: string;
  readonly queued?: number;
  readonly dropped?: number;
}

export interface MnemosyneMemoryAdapterOptions {
  readonly scopeId: string;
  readonly client: MnemosyneClient;
  readonly spaceId?: string;
  readonly scamReader?: ScamReader;
  readonly defaultLevel?: string;
  readonly storage?: ScopeStorage;
  readonly onAudit?: (event: MnemosyneAuditEvent) => void;
}

export interface MnemosyneMemoryInstance extends MemoryCapability {
  readonly layer: ReturnType<typeof bindMemoryLayers>;
  /** Drains any queued writes in FIFO order. Returns the number of writes delivered. */
  flushQueue(): Promise<number>;
  /** Current queue and drop counters persisted in `cardea.db` (`adapter_kv`). */
  queueStats(): Promise<{ readonly queued: number; readonly dropped: number }>;
  /** Closes the underlying client. */
  close(): Promise<void>;
  /** Resolver lifecycle hook. */
  dispose(): Promise<void>;
}

type QueuedWrite =
  | { readonly op: 'putRecord'; readonly payload: MnemosyneRecordPayload }
  | { readonly op: 'putConversation'; readonly payload: MnemosyneConversationPayload }
  | { readonly op: 'removeConversation'; readonly conversationId: string }
  | {
      readonly op: 'upsertNode';
      readonly node: KnowledgeNodeInput & { provenance: MemoryProvenance; level?: string };
    }
  | { readonly op: 'removeNode'; readonly id: string }
  | { readonly op: 'setKeys'; readonly id: string; readonly keys: readonly KnowledgeKey[] }
  | { readonly op: 'link'; readonly edge: KnowledgeEdge }
  | { readonly op: 'unlink'; readonly from: string; readonly to: string; readonly rel: string }
  | { readonly op: 'forget'; readonly contactId: string };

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

/** Reads persisted queue & drop counts from `ScopeStorage` (used by both the adapter and `doctor`). */
export async function readMnemosyneQueueStats(
  storage: ScopeStorage | undefined,
): Promise<{ readonly queued: number; readonly dropped: number }> {
  if (storage === undefined) return { queued: 0, dropped: 0 };
  const rawQueue = await storage.get(MNEMOSYNE_QUEUE_STORAGE_KEY);
  const rawDropped = await storage.get(MNEMOSYNE_DROPPED_STORAGE_KEY);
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

const FEATURES: MemoryFeatures = Object.freeze({
  graph: true,
  search: true,
  erase: true,
  export: true,
  conversations: true,
  installScope: true,
});

/** Creates a `MemoryCapability` instance backed by Mnemosyne. */
export function createMnemosyneMemoryAdapter(opts: MnemosyneMemoryAdapterOptions): MnemosyneMemoryInstance {
  const { client, storage, onAudit, defaultLevel } = opts;
  let inOutage = false;

  async function loadQueue(): Promise<QueuedWrite[]> {
    if (storage === undefined) return [];
    const raw = await storage.get(MNEMOSYNE_QUEUE_STORAGE_KEY);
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
    await storage.set(MNEMOSYNE_QUEUE_STORAGE_KEY, JSON.stringify(queue));
  }

  async function incrementDropped(): Promise<number> {
    if (storage === undefined) return 1;
    const raw = await storage.get(MNEMOSYNE_DROPPED_STORAGE_KEY);
    const next = (raw !== undefined ? Number.parseInt(raw, 10) || 0 : 0) + 1;
    await storage.set(MNEMOSYNE_DROPPED_STORAGE_KEY, String(next));
    return next;
  }

  async function enqueueWrite(write: QueuedWrite): Promise<void> {
    if (storage === undefined) return;
    const queue = await loadQueue();
    queue.push(write);
    if (queue.length > MNEMOSYNE_WRITE_QUEUE_MAX) {
      queue.shift();
      const dropped = await incrementDropped();
      await saveQueue(queue);
      onAudit?.({ kind: 'queue_drop', queued: queue.length, dropped });
    } else {
      await saveQueue(queue);
    }
  }

  async function replayWrite(write: QueuedWrite): Promise<void> {
    switch (write.op) {
      case 'putRecord':
        await client.putRecord(write.payload);
        return;
      case 'putConversation':
        await client.putConversation(write.payload);
        return;
      case 'removeConversation':
        await client.removeConversation(write.conversationId);
        return;
      case 'upsertNode':
        await client.upsertNode(write.node);
        return;
      case 'removeNode':
        await client.removeNode(write.id);
        return;
      case 'setKeys':
        await client.setKeys(write.id, write.keys);
        return;
      case 'link':
        await client.link(write.edge);
        return;
      case 'unlink':
        await client.unlink(write.from, write.to, write.rel);
        return;
      case 'forget':
        await client.forget(write.contactId);
        return;
    }
  }

  async function flushQueue(): Promise<number> {
    if (storage === undefined) return 0;
    const queue = await loadQueue();
    if (queue.length === 0) return 0;
    let delivered = 0;
    while (queue.length > 0) {
      const next = queue[0];
      if (next === undefined) break;
      try {
        await replayWrite(next);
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

  function recordOutage(operation: string): void {
    if (!inOutage) {
      inOutage = true;
      onAudit?.({ kind: 'outage', operation });
    }
  }

  async function safeWrite(write: QueuedWrite, operation: string): Promise<void> {
    await flushQueue();
    try {
      await replayWrite(write);
      inOutage = false;
    } catch {
      recordOutage(operation);
      await enqueueWrite(write);
    }
  }

  async function safeRead<T>(fn: () => Promise<T>, fallback: T, operation: string): Promise<T> {
    await flushQueue();
    try {
      const res = await fn();
      inOutage = false;
      return res;
    } catch {
      recordOutage(operation);
      return fallback;
    }
  }

  // Public knowledge is never sent to Mnemosyne.
  const publicReader: PublicKnowledgeReader = Object.freeze({
    list: async () => [],
    get: async () => undefined,
    search: async () => [],
  });

  async function entry(key: string, getOpts: MemoryGetOptions = {}): Promise<MemoryEntry | undefined> {
    checkKey(key);
    const contactId = contactIdOf(getOpts.contact);
    if (contactId !== undefined && !mayHoldPrivate(getOpts.contact)) {
      return undefined;
    }
    const scope: MemoryScopeKind = getOpts.scope ?? 'receptionist';
    const raw = await safeRead(
      () =>
        client.getRecord({
          scope,
          ...(contactId !== undefined ? { contactId } : {}),
          key,
          ...(getOpts.sourceReceptionistId !== undefined ? { sourceReceptionistId: getOpts.sourceReceptionistId } : {}),
        }),
      undefined,
      'mnemosyne.entry',
    );
    if (raw === undefined) return undefined;
    return {
      value: raw.value,
      visibility: contactId !== undefined ? 'private' : readVisibility(raw.visibility),
      provenance: readProvenance(raw.provenance),
      ...(raw.sourceReceptionistId !== undefined ? { sourceReceptionistId: raw.sourceReceptionistId } : {}),
    };
  }

  async function get(key: string, getOpts?: MemoryGetOptions): Promise<unknown | undefined> {
    return (await entry(key, getOpts))?.value;
  }

  async function put(key: string, value: unknown, putOpts: MemoryPutOptions = {}): Promise<void> {
    const checked = checkPut(key, value, putOpts);
    const scope: MemoryScopeKind = putOpts.scope ?? 'receptionist';
    const payload: MnemosyneRecordPayload = {
      scope,
      ...(checked.contactId !== undefined ? { contactId: checked.contactId } : {}),
      key,
      value: JSON.parse(checked.json),
      visibility: checked.visibility,
      provenance: checked.provenance,
      ...(putOpts.sourceReceptionistId !== undefined ? { sourceReceptionistId: putOpts.sourceReceptionistId } : {}),
      ...(scope === 'receptionist' && defaultLevel !== undefined ? { level: defaultLevel } : {}),
    };
    await safeWrite({ op: 'putRecord', payload }, 'mnemosyne.put');
  }

  async function putForContact(contactId: string, key: string, value: string): Promise<void> {
    if (typeof contactId !== 'string' || contactId.length === 0) {
      throw new TypeError('a contact needs a contact id');
    }
    checkKey(key);
    if (typeof value !== 'string') {
      throw new TypeError('putForContact value must be a string');
    }
    const payload: MnemosyneRecordPayload = {
      scope: 'receptionist',
      contactId,
      key,
      value,
      visibility: 'private',
      provenance: 'operator',
      ...(defaultLevel !== undefined ? { level: defaultLevel } : {}),
    };
    await safeWrite({ op: 'putRecord', payload }, 'mnemosyne.putForContact');
  }

  async function putConversation(contact: ContactRef, input: ConversationRecordInput): Promise<void> {
    const contactId = contactIdOf(contact);
    if (contactId === undefined || !mayHoldPrivate(contact)) {
      throw new MemoryRefusedError('assurance');
    }
    const { text, spoken } = conversationTexts(input.turns);
    const payload: MnemosyneConversationPayload = {
      contactId,
      conversationId: input.conversationId,
      day: input.startedAt.slice(0, 10),
      text,
      spoken,
      ...(input.sourceReceptionistId !== undefined ? { sourceReceptionistId: input.sourceReceptionistId } : {}),
      ...(defaultLevel !== undefined ? { level: defaultLevel } : {}),
    };
    await safeWrite({ op: 'putConversation', payload }, 'mnemosyne.putConversation');
  }

  async function recall(
    contact: ContactRef,
    query: string,
    recallOpts: RecallOptions = {},
  ): Promise<readonly RecallPassage[]> {
    const contactId = contactIdOf(contact);
    if (contactId === undefined || !mayHoldPrivate(contact) || query.trim() === '' || recallOpts.limit === 0) {
      return [];
    }
    const passages = await safeRead(
      () =>
        client.recall({
          contactId,
          query,
          ...(recallOpts.limit !== undefined ? { limit: recallOpts.limit } : {}),
          ...(recallOpts.excludeConversation !== undefined
            ? { excludeConversation: recallOpts.excludeConversation }
            : {}),
          ...(recallOpts.sourceReceptionistId !== undefined
            ? { sourceReceptionistId: recallOpts.sourceReceptionistId }
            : {}),
        }),
      [],
      'mnemosyne.recall',
    );
    return passages.filter((p) => p.conversationId !== recallOpts.excludeConversation);
  }

  async function removeConversation(conversationId: string): Promise<boolean> {
    await flushQueue();
    try {
      const removed = await client.removeConversation(conversationId);
      inOutage = false;
      return removed;
    } catch {
      recordOutage('mnemosyne.removeConversation');
      await enqueueWrite({ op: 'removeConversation', conversationId });
      return false;
    }
  }

  async function forget(contactId: string): Promise<ForgetReport> {
    await flushQueue();
    try {
      const report = await client.forget(contactId);
      inOutage = false;
      return {
        contactId: report.contactId,
        nodesRemoved: report.nodesRemoved,
        keysRemoved: report.keysRemoved,
        edgesRemoved: report.edgesRemoved,
        recordsRemoved: report.recordsRemoved,
        conversationsRemoved: report.conversationsRemoved ?? 0,
      };
    } catch {
      recordOutage('mnemosyne.forget');
      await enqueueWrite({ op: 'forget', contactId });
      return {
        contactId,
        nodesRemoved: 0,
        keysRemoved: 0,
        edgesRemoved: 0,
        recordsRemoved: 0,
        conversationsRemoved: 0,
      };
    }
  }

  function buildGraph(writer: MemoryWriter): KnowledgeGraph {
    const stampedProvenance = writerProvenance(writer);

    return {
      async upsertNode(input: KnowledgeNodeInput): Promise<KnowledgeNode> {
        const now = new Date().toISOString();
        const nodePayload = {
          ...input,
          visibility: readVisibility(input.visibility ?? 'private'),
          provenance: stampedProvenance,
          ...(defaultLevel !== undefined ? { level: defaultLevel } : {}),
        };
        await flushQueue();
        try {
          const saved = await client.upsertNode(nodePayload);
          inOutage = false;
          return saved;
        } catch {
          recordOutage('mnemosyne.graph.upsertNode');
          await enqueueWrite({ op: 'upsertNode', node: nodePayload });
          return {
            id: input.id,
            kind: input.kind,
            title: input.title,
            ...(input.body !== undefined ? { body: input.body } : {}),
            props: { ...(input.props ?? {}) },
            visibility: nodePayload.visibility,
            provenance: stampedProvenance,
            ...(input.contactId !== undefined ? { contactId: input.contactId } : {}),
            created_at: now,
            updated_at: now,
          };
        }
      },

      getNode: async (id: string) => {
        const node = await safeRead(() => client.getNode(id), undefined, 'mnemosyne.graph.getNode');
        return node === undefined
          ? undefined
          : { ...node, visibility: readVisibility(node.visibility), provenance: readProvenance(node.provenance) };
      },

      async removeNode(id: string): Promise<boolean> {
        await flushQueue();
        try {
          const removed = await client.removeNode(id);
          inOutage = false;
          return removed;
        } catch {
          recordOutage('mnemosyne.graph.removeNode');
          await enqueueWrite({ op: 'removeNode', id });
          return false;
        }
      },

      listNodes: (listOpts?: { kind?: string; limit?: number; after?: string }) =>
        safeRead(() => client.listNodes(listOpts), [], 'mnemosyne.graph.listNodes'),

      setKeys: (id: string, keys: readonly KnowledgeKey[]) =>
        safeWrite({ op: 'setKeys', id, keys }, 'mnemosyne.graph.setKeys'),

      lookup: (kind: KnowledgeKeyKind, value: string) =>
        safeRead(() => client.lookup(kind, value), [], 'mnemosyne.graph.lookup'),

      link: (edge: KnowledgeEdge) => {
        const stamped: KnowledgeEdge = {
          ...edge,
          visibility: readVisibility(edge.visibility),
          provenance: stampedProvenance,
        };
        return safeWrite({ op: 'link', edge: stamped }, 'mnemosyne.graph.link');
      },

      async unlink(from: string, to: string, rel: string): Promise<boolean> {
        await flushQueue();
        try {
          const removed = await client.unlink(from, to, rel);
          inOutage = false;
          return removed;
        } catch {
          recordOutage('mnemosyne.graph.unlink');
          await enqueueWrite({ op: 'unlink', from, to, rel });
          return false;
        }
      },

      neighbours: (id: string, nOpts?: { rel?: string; depth?: 1 | 2 | 3; at?: string }) =>
        safeRead(() => client.neighbours(id, nOpts), [], 'mnemosyne.graph.neighbours'),

      search: (query: string, sOpts?: { kinds?: readonly string[]; limit?: number }) =>
        safeRead(() => client.searchNodes(query, sOpts), [], 'mnemosyne.graph.search'),
    };
  }

  async function* exportRecords(): AsyncIterable<ExportRecord> {
    const records = await safeRead(() => client.exportAll(), [], 'mnemosyne.export');
    for (const rec of records) {
      yield rec;
    }
  }

  return {
    layer: bindMemoryLayers(opts.spaceId ?? 'default', opts.scopeId, opts.scamReader),
    put,
    get,
    entry,
    putForContact,
    public: () => publicReader,
    features: () => ({ ...FEATURES }),
    graph: buildGraph,
    forget,
    export: exportRecords,
    putConversation,
    recall,
    removeConversation,
    flushQueue,
    queueStats: () => readMnemosyneQueueStats(storage),
    close: () => client.close(),
    dispose: () => client.close(),
  };
}
