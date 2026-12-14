import { isDeepStrictEqual } from 'node:util';
// Keep one queue per receptionist. A read or write owns the adapter until it settles,
// including the gap between resolution and invoking the adapter. Other receptionists
// and long-lived channel sessions never wait on this queue.
import {
  type AdapterDescriptor,
  createScope,
  type MemoryCapability,
  type Resolver,
  type Scope,
} from '@cardea/conversation';
import { guardedPublicReader } from '@cardea/conversation/public';
import { NoConversationsError } from '../calls/memory-seam.js';

export function createLiveMemory(resolver: Resolver) {
  const tails = new Map<string, Promise<void>>();
  let closed = false;
  function memory(slug: string): MemoryCapability {
    function run<T>(work: (adapter: MemoryCapability) => Promise<T>): Promise<T> {
      if (closed) return Promise.reject(new Error('Memory closed'));
      const task = (tails.get(slug) ?? Promise.resolve()).then(async () => {
        const result = await resolver.get(slug, 'memory');
        if (!result.ok) throw new Error('Memory unavailable');
        return work(result.instance as MemoryCapability);
      });
      const tail = task.then(
        () => {},
        () => {},
      );
      tails.set(slug, tail);
      void tail.then(() => {
        if (tails.get(slug) === tail) tails.delete(slug);
      });
      return task;
    }
    // The guard times the entire request, including resolution. The underlying
    // adapter stays leased until its read settles even if the visitor times out.
    const live: MemoryCapability = {
      put: (key, value, options) => run((adapter) => adapter.put(key, value, options)),
      get: (key, options) => run((adapter) => adapter.get(key, options)).catch(() => undefined),
      entry: (key, options) => run((adapter) => adapter.entry(key, options)).catch(() => undefined),
      public: () => ({
        list: () => run((adapter) => adapter.public().list()),
        get: (id) => run((adapter) => adapter.public().get(id)),
      }),
      // Everything that erases refuses an adapter that cannot (data-handling/erase.ts), so this one can.
      forget: (contactId) =>
        run(async (adapter) => {
          if (adapter.forget === undefined) throw new Error('This memory cannot erase one contact');
          return adapter.forget(contactId);
        }),
      putConversation: (contact, input) =>
        run(async (adapter) => {
          if (adapter.putConversation === undefined) throw new NoConversationsError();
          await adapter.putConversation(contact, input);
        }),
      recall: (contact, query, options) =>
        run(async (adapter) => (await adapter.recall?.(contact, query, options)) ?? []),
      removeConversation: (id) => run(async (adapter) => (await adapter.removeConversation?.(id)) ?? false),
      features: () => Object.freeze({ graph: false, search: false, erase: false, export: false }),
    };
    // The live memory declares no search, so its reader offers none.
    const { list, get } = guardedPublicReader(async () => live);
    const reader = Object.freeze({ list, get });
    return Object.freeze({ ...live, public: () => reader });
  }
  return {
    memory,
    async drain() {
      closed = true;
      await Promise.all(tails.values());
    },
  };
}

// Exercise the configured descriptor against disposable storage. Memory has no delete
// operation, and a public probe in the receptionist's own storage would be visible.
export async function memorySelfTest(adapter: AdapterDescriptor<string>, scope: Scope, settings: unknown) {
  const data = new Map<string, string>();
  const scratch = createScope({
    ...scope,
    storage: {
      async get(key) {
        return data.get(key);
      },
      async set(key, value) {
        data.set(key, value);
      },
      async delete(key) {
        data.delete(key);
      },
    },
  });
  const memory = (await adapter.create(scratch, adapter.settingsSchema.parse(settings))) as MemoryCapability & {
    dispose?(): Promise<void>;
  };
  try {
    const entry = { id: 'probe', kind: 'info', title: 'Check', body: 'Example', updated_at: '2026-01-01' };
    await memory.put(entry.id, entry, { visibility: 'public' });
    const stored = await memory.get(entry.id);
    const visible = await guardedPublicReader(async () => memory).get(entry.id);
    if (!isDeepStrictEqual(stored, entry) || !isDeepStrictEqual(visible, entry))
      throw new Error('Memory probe mismatch');
  } finally {
    await memory.dispose?.();
  }
}
