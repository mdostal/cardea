import type { LlmAdapter } from '@cardea/conversation';
import { compareWaiting } from '../calls/compare.js';
import type { NotesSource } from '../contracts/notes-source.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

async function poll(mechanism: AdapterMechanism, home: HomePath, slug: Slug, signal: AbortSignal) {
  const pending = await readReceptionistFile(home, slug, (db) =>
    db.get("select 1 from call_comparisons where state='waiting' limit 1"),
  );
  if (!pending || signal.aborted) return;
  const file = await openReceptionistFile(home, slug);
  try {
    const runtime = mechanism.open(home);
    try {
      await compareWaiting(file.store, {
        signal,
        now: Date.now,
        async source(id) {
          const resolved = await runtime.resolver.get(slug, 'notes_source');
          if (!resolved.ok || resolved.adapterId !== id) throw new Error('Notes source unavailable');
          return resolved.instance as NotesSource;
        },
        async model() {
          const resolved = await runtime.resolver.get(slug, 'llm');
          if (!resolved.ok) throw new Error('Comparison model unavailable');
          return resolved.instance as LlmAdapter;
        },
      });
    } finally {
      await runtime.close();
    }
  } finally {
    await file.close();
  }
}

// Durable jobs resume after a restart. A slow round never overlaps the next one.
export function startComparisons(mechanism: AdapterMechanism, home: HomePath, slugs: Slug[]) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout;
  async function tick() {
    for (const slug of slugs) {
      if (controller.signal.aborted) return;
      try {
        await poll(mechanism, home, slug, controller.signal);
      } catch {
        // A temporarily unavailable file is retried next round. Never log provider errors.
      }
    }
    if (!controller.signal.aborted)
      timer = setTimeout(() => {
        running = tick();
      }, 60_000);
  }
  let running = tick();
  return {
    async stop() {
      controller.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
