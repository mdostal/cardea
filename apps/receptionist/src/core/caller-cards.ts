// Opens the callers' cards of one receptionist outside a conversation (M6-02): `cardea memory cards build`,
// and the updates an earlier run left waiting, which the service finishes once at start. It uses the
// receptionist's own model, memory adapter and file, as its conversations do.
import type { AdapterDescriptor, LlmAdapter, MemoryCapability } from '@cardea/conversation';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { type CardQueue, createCardQueue } from '../calls/card-queue.js';
import { createRecallIndex, hasUnindexed } from '../calls/recall-index.js';
import { fixedLinesOf } from '../channels/host.js';
import type { Logger } from '../log/logger.js';
import { settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { AdapterMechanism } from './main.js';

/** The cards of one receptionist could not be reached; the message names why. */
export class CallerCardsError extends Error {
  override readonly name = 'CallerCardsError';
}

export interface CallerCardsAccess extends Pick<CardQueue, 'missing' | 'build' | 'resume'> {
  close(): Promise<void>;
}

export async function openCallerCards(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  opts: { warn?(error: unknown, message: string): void; signal?: AbortSignal } = {},
): Promise<CallerCardsAccess> {
  const runtime = mechanism.open(home);
  try {
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) {
      throw new CallerCardsError(`There is no receptionist ${slug}. Run cardea receptionist list to see them.`);
    }
    const descriptor =
      (mechanism.registry.get(MEMORY_BUILTIN_ID) as AdapterDescriptor<'memory'> | undefined) ?? memoryBuiltin;
    const { storage } = await runtime.access.scopeFor(slug, descriptor);
    const store = storage === undefined ? undefined : storeForScopeStorage(storage);
    if (store === undefined) throw new CallerCardsError(`The database of ${slug} could not be opened.`);
    const memory = await runtime.resolver.get(slug, 'memory');
    if (!memory.ok) {
      throw new CallerCardsError(`Memory is not available: ${memory.reason}. Nothing was changed.`);
    }
    const queue = createCardQueue({
      store,
      receptionistId: row.id,
      memory: memory.instance as MemoryCapability,
      async llm() {
        const model = await runtime.resolver.get(slug, 'llm');
        if (!model.ok) throw new CallerCardsError(`${slug} has no usable model: ${model.reason}.`);
        return model.instance as LlmAdapter;
      },
      ...opts,
    });
    const index = createRecallIndex({
      store,
      receptionistId: row.id,
      memory: memory.instance as MemoryCapability,
      fixedLines: async () =>
        fixedLinesOf(
          await settingsConfigSource({ readSettings: async () => (await readSettings(store)).document }).load(),
        ),
      ...opts,
    });
    return {
      missing: queue.missing,
      build: queue.build,
      async resume() {
        await index.catchUp();
        await queue.resume();
      },
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

/** True when a card update or a call that cannot be searched yet is waiting. Throws when the file cannot be read. */
export function hasWaitingMemory(home: HomePath, slug: Slug): Promise<boolean> {
  return readReceptionistFile(
    home,
    slug,
    async (store) =>
      (await store.get("select 1 as found from card_updates where state = 'waiting' limit 1")) !== undefined ||
      (await hasUnindexed(store)),
  );
}

/** Finishes the waiting card updates of every ready receptionist, once, in the background. */
export function startCardRetries(opts: {
  receptionists: readonly Slug[];
  waiting(slug: Slug): Promise<boolean>;
  open(slug: Slug, signal: AbortSignal): Promise<Pick<CallerCardsAccess, 'resume' | 'close'>>;
  log: Pick<Logger, 'warn'>;
}): { stop(): Promise<void> } {
  const ending = new AbortController();
  let running: Promise<void> = Promise.resolve();
  const retryAll = async (): Promise<void> => {
    for (const slug of opts.receptionists) {
      if (ending.signal.aborted) return;
      try {
        if (!(await opts.waiting(slug))) continue;
        const cards = await opts.open(slug, ending.signal);
        try {
          await cards.resume();
        } finally {
          await cards.close();
        }
      } catch (error) {
        opts.log.warn({ err: error, receptionist: slug }, 'waiting cards of callers could not be updated');
      }
    }
  };
  const first = setTimeout(() => {
    running = retryAll();
  }, 0);
  first.unref();
  return {
    async stop() {
      ending.abort();
      clearTimeout(first);
      await running;
    },
  };
}
