// `memory.builtin`: the memory adapter that ships with the engine (R0.6). It
// keeps JSON records in the `ScopeStorage` the host gives it, so in the
// receptionist application a receptionist's memory lives in that
// receptionist's own file. The knowledge-graph epic replaces the storage
// format; the adapter id stays.
//
// Storage layout (inside this adapter's own key prefix):
// - `e:["<contact id>"|null,"<key>"]` holds one record as JSON:
//   `{ v: 1, value, visibility, provenance }`;
// - `public-index` holds the keys of the scope-wide public records as a JSON
//   list, because `ScopeStorage` has no way to enumerate keys.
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
} from './contract.js';
import { type PublicEntry, type PublicKnowledgeReader, parsePublicEntry } from './public-entry.js';

export const MEMORY_BUILTIN_ID = 'memory.builtin';

const PUBLIC_INDEX = 'public-index';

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

/** The memory of one scope over that scope's storage. */
export function createBuiltinMemory(storage: ScopeStorage): MemoryCapability {
  // Writes run one after another, so two puts cannot interleave on the public index.
  let writes: Promise<void> = Promise.resolve();
  const serial = (task: () => Promise<void>): Promise<void> => {
    const run = writes.then(task);
    writes = run.catch(() => {});
    return run;
  };

  const readIndex = async (): Promise<string[]> => {
    const stored = parse(await storage.get(PUBLIC_INDEX));
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : [];
  };

  const stored = async (contactId: string | undefined, key: string): Promise<Record<string, unknown> | undefined> => {
    const record = parse(await storage.get(slot(contactId, key)));
    return isRecord(record) && 'value' in record ? record : undefined;
  };

  const entry = async (key: string, opts: MemoryGetOptions = {}): Promise<MemoryEntry | undefined> => {
    checkKey(key);
    const contactId = contactIdOf(opts.contact);
    const record = await stored(contactId, key);
    if (record === undefined) return undefined;
    // A record about a contact is always private, whatever its stored visibility says.
    const visibility = contactId === undefined ? readVisibility(record.visibility) : 'private';
    if (contactId !== undefined && !mayHoldPrivate(opts.contact)) return undefined;
    return Object.freeze({ value: record.value, visibility, provenance: readProvenance(record.provenance) });
  };

  const publicEntries = async (): Promise<readonly PublicEntry[]> => {
    const entries: PublicEntry[] = [];
    const seen = new Set<string>();
    for (const key of await readIndex()) {
      const record = await stored(undefined, key);
      if (record === undefined || record.visibility !== 'public') continue;
      const parsed = parsePublicEntry(record.value);
      if (parsed === undefined || seen.has(parsed.id)) continue;
      seen.add(parsed.id);
      entries.push(parsed);
    }
    return Object.freeze(entries);
  };

  const reader: PublicKnowledgeReader = Object.freeze({
    list: publicEntries,
    get: async (id: string) => (await publicEntries()).find((item) => item.id === id),
  });

  const memory: MemoryCapability = {
    async put(key, value, opts) {
      const { json, contactId, visibility, provenance } = checkPut(key, value, opts);
      await serial(async () => {
        await storage.set(
          slot(contactId, key),
          JSON.stringify({ v: 1, value: JSON.parse(json), visibility, provenance }),
        );
        if (contactId !== undefined) return;
        const index = await readIndex();
        const listed = index.includes(key);
        if (visibility === 'public' && !listed) await storage.set(PUBLIC_INDEX, JSON.stringify([...index, key]));
        if (visibility !== 'public' && listed) {
          await storage.set(PUBLIC_INDEX, JSON.stringify(index.filter((item) => item !== key)));
        }
      });
    },
    get: async (key, opts) => (await entry(key, opts))?.value,
    entry,
    public: () => reader,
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
