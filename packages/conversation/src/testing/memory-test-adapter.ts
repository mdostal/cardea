// A second memory adapter, for tests only: the conformance suite runs against
// it beside `memory.builtin`, and the swap proof swaps between the two. It
// shares the contract's checks and nothing else with the built-in adapter: it
// keeps one JSON document per scope, not one row per record.
import { z } from 'zod';
import type { AdapterDescriptor } from '../capabilities/descriptor.js';
import type { ScopeStorage } from '../capabilities/scope.js';
import {
  checkKey,
  checkPut,
  contactIdOf,
  type MemoryCapability,
  type MemoryEntry,
  type MemoryGetOptions,
  mayHoldPrivate,
  readProvenance,
  readVisibility,
} from '../memory/contract.js';
import { type PublicEntry, type PublicKnowledgeReader, parsePublicEntry } from '../memory/public-entry.js';

const DOCUMENT_KEY = 'document';

interface Row {
  key: string;
  contactId: string | null;
  value: unknown;
  visibility?: unknown;
  provenance?: unknown;
}

function isRow(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Partial<Row>;
  return typeof row.key === 'string' && (row.contactId === null || typeof row.contactId === 'string') && 'value' in row;
}

/** The test adapter's memory over one scope's storage. */
export function createTestMemory(storage: ScopeStorage): MemoryCapability {
  let writes: Promise<void> = Promise.resolve();

  const load = async (): Promise<Row[]> => {
    const raw = await storage.get(DOCUMENT_KEY);
    if (raw === undefined) return [];
    try {
      const rows: unknown = JSON.parse(raw);
      return Array.isArray(rows) ? rows.filter(isRow) : [];
    } catch {
      return [];
    }
  };

  const entry = async (key: string, opts: MemoryGetOptions = {}): Promise<MemoryEntry | undefined> => {
    checkKey(key);
    const contactId = contactIdOf(opts.contact) ?? null;
    const row = (await load()).find((item) => item.key === key && item.contactId === contactId);
    if (row === undefined) return undefined;
    if (contactId !== null && !mayHoldPrivate(opts.contact)) return undefined;
    return Object.freeze({
      value: row.value,
      visibility: contactId === null ? readVisibility(row.visibility) : 'private',
      provenance: readProvenance(row.provenance),
    });
  };

  const publicEntries = async (): Promise<readonly PublicEntry[]> => {
    const byId = new Map<string, PublicEntry>();
    for (const row of await load()) {
      if (row.contactId !== null || row.visibility !== 'public') continue;
      const parsed = parsePublicEntry(row.value);
      if (parsed !== undefined && !byId.has(parsed.id)) byId.set(parsed.id, parsed);
    }
    return Object.freeze([...byId.values()]);
  };

  const reader: PublicKnowledgeReader = Object.freeze({
    list: publicEntries,
    get: async (id: string) => (await publicEntries()).find((item) => item.id === id),
  });

  const features = Object.freeze({ graph: false, search: false, erase: false, export: false });

  const memory: MemoryCapability = {
    async put(key, value, opts) {
      const checked = checkPut(key, value, opts);
      const contactId = checked.contactId ?? null;
      const run = writes.then(async () => {
        const rows = (await load()).filter((item) => !(item.key === key && item.contactId === contactId));
        rows.push({
          key,
          contactId,
          value: JSON.parse(checked.json),
          visibility: checked.visibility,
          provenance: checked.provenance,
        });
        await storage.set(DOCUMENT_KEY, JSON.stringify(rows));
      });
      writes = run.catch(() => {});
      await run;
    },
    async putForContact(contactId, key, value) {
      if (typeof contactId !== 'string' || contactId.length === 0) throw new TypeError('a contact needs a contact id');
      checkKey(key);
      if (typeof value !== 'string') throw new TypeError('putForContact value must be a string');
      const run = writes.then(async () => {
        const rows = (await load()).filter((item) => !(item.key === key && item.contactId === contactId));
        rows.push({ key, contactId, value, visibility: 'private', provenance: 'operator' });
        await storage.set(DOCUMENT_KEY, JSON.stringify(rows));
      });
      writes = run.catch(() => {});
      await run;
    },
    get: async (key, opts) => (await entry(key, opts))?.value,
    entry,
    public: () => reader,
    features: () => features,
  };
  return Object.freeze(memory);
}

/** A test-only memory adapter. Nothing in the application registers it. */
export function memoryTestAdapter(id: `memory.${string}` = 'memory.test'): AdapterDescriptor<'memory'> {
  return {
    descriptorVersion: 1,
    id,
    capability: 'memory',
    title: `Test memory ${id}`,
    summary: 'A memory adapter for tests: one JSON document per scope.',
    firstParty: true,
    needsStorage: true,
    settingsVersion: 1,
    settingsSchema: z.object({}).strict(),
    secrets: [],
    wizardSteps: [
      { id: 'info', title: 'Test memory', help: 'A test-only adapter; there is nothing to set.', fields: [] },
    ],
    doctor: async () => [{ level: 'ok', message: `${id} is ready` }],
    create: async (scope) => {
      if (scope.storage === undefined) throw new Error(`${id} needs adapter storage, and the host gave none`);
      return createTestMemory(scope.storage);
    },
  };
}
