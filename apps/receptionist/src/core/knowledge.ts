// Opens the operator knowledge of one receptionist (M5-K): entries in the receptionist's own
// built-in store whatever memory adapter is selected, contacts in the selected adapter's graph.
import type { AdapterDescriptor, KnowledgeGraph, MemoryCapability } from '@cardea/conversation';
import { createBuiltinMemory } from '@cardea/conversation/public';
import { createSqliteGraphStorage, MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { catalogue } from '../knowledge/catalogue.js';
import { projectionReader } from '../knowledge/projection.js';
import { createKnowledgeService, type KnowledgeAccess } from '../knowledge/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { AdapterMechanism } from './main.js';

/** The built-in store's key of a record that names no contact (see `createBuiltinMemory`). */
const publicSlot = (key: string): string => `e:${JSON.stringify([null, key])}`;

/** Where the drafted list waits: a key of its own, which neither the memory nor the graph reads. */
const DRAFT_KEY = 'knowledge-draft';

export async function openKnowledge(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
): Promise<KnowledgeAccess> {
  const runtime = mechanism.open(home);
  try {
    if ((await runtime.access.receptionist(slug)) === undefined) {
      throw new Error(`There is no receptionist ${slug}. Run cardea receptionist list to see them.`);
    }
    const descriptor =
      (mechanism.registry.get(MEMORY_BUILTIN_ID) as AdapterDescriptor<'memory'> | undefined) ?? memoryBuiltin;
    const scope = await runtime.access.scopeFor(slug, descriptor);
    const storage = scope.storage;
    const store = storage === undefined ? undefined : storeForScopeStorage(storage);
    if (storage === undefined || store === undefined) {
      throw new Error(`The knowledge of ${slug} lives in its own database, which could not be opened.`);
    }
    const selected = await runtime.resolver.get(slug, 'memory');
    const builtin =
      selected.ok && selected.adapterId === MEMORY_BUILTIN_ID
        ? (selected.instance as MemoryCapability)
        : ((await descriptor.create(scope, descriptor.settingsSchema.parse({}))) as MemoryCapability);
    const contacts = selected.ok
      ? { adapterId: selected.adapterId, memory: selected.instance as MemoryCapability }
      : { adapterId: 'memory', reason: `Contacts are not available: ${selected.reason}. Nothing was changed.` };
    const contactSalt = await ensureContactSalt(store);
    const isBuiltinContacts = selected.ok && selected.adapterId === MEMORY_BUILTIN_ID;
    const withImportTransaction = isBuiltinContacts
      ? async <T>(fn: (graph: KnowledgeGraph) => Promise<T>): Promise<T> =>
          store.transaction(async (tx) => {
            const txMemory = createBuiltinMemory(storage, {
              graph: createSqliteGraphStorage(tx, { contactSalt }),
            });
            const txGraph = txMemory.graph?.('import');
            if (txGraph === undefined) throw new Error('The built-in store has no knowledge graph in this build.');
            return fn(txGraph);
          })
      : undefined;
    const owner = store as ReceptionistStore;
    const install = owner.install;
    const service = createKnowledgeService({
      levels: catalogue((await install?.installSettings())?.knowledge_levels),
      ...(install
        ? { syncPublic: async () => install.syncPublic(owner.receptionistId, await projectionReader(store).list()) }
        : {}),
      builtin,
      dropPublicRecord: (key) => storage.delete(publicSlot(key)),
      draft: {
        read: () => storage.get(DRAFT_KEY),
        write: (text) => storage.set(DRAFT_KEY, text),
        clear: () => storage.delete(DRAFT_KEY),
      },
      contacts,
      contactSalt,
      ...(withImportTransaction !== undefined ? { withImportTransaction } : {}),
    });
    return { ...service, close: () => runtime.close() };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
