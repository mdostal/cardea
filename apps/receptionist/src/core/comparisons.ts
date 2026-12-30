import type { LlmAdapter } from '@cardea/conversation';
import type { CallNotes } from '../calls/notes.js';
import type { NotesSource } from '../contracts/notes-source.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import { NOT_RUNNING, writeWaitingNotes } from './call-notes.js';
import { compareWaiting } from './compare-notes.js';
import type { AdapterMechanism } from './main.js';

export interface ComparisonHooks {
  /** A call's notes were written (PANT-3400): the operator is told on their own channels and by push. */
  notesWritten?(slug: Slug, callId: string, notes: CallNotes): void;
}

async function poll(
  mechanism: AdapterMechanism,
  home: HomePath,
  slug: Slug,
  signal: AbortSignal,
  hooks: ComparisonHooks,
) {
  const pending = await readReceptionistFile(home, slug, async (db) => ({
    comparisons:
      (await db.get(
        `select 1 from call_comparisons j join calls c on c.id = j.call_id where j.state='waiting' and ${NOT_RUNNING} limit 1`,
      )) !== undefined,
    notes:
      (await db.get(
        `select 1 from call_notes n join calls c on c.id = n.call_id where n.state='waiting' and ${NOT_RUNNING} limit 1`,
      )) !== undefined,
  }));
  if ((!pending.comparisons && !pending.notes) || signal.aborted) return;
  const file = await openReceptionistFile(home, slug);
  try {
    const runtime = mechanism.open(home);
    const model = async () => {
      const resolved = await runtime.resolver.get(slug, 'llm');
      if (!resolved.ok) throw new Error('Model unavailable');
      return resolved.instance as LlmAdapter;
    };
    try {
      // Notes by topic and action items (PANT-3308) share the round and the model.
      if (pending.notes)
        await writeWaitingNotes(file.store, {
          signal,
          model,
          written: (id, notes) => hooks.notesWritten?.(slug, id, notes),
        });
      if (pending.comparisons && !signal.aborted)
        await compareWaiting(file.store, {
          signal,
          now: Date.now,
          async source(id) {
            const resolved = await runtime.resolver.get(slug, 'notes_source');
            if (!resolved.ok || resolved.adapterId !== id) throw new Error('Notes source unavailable');
            return resolved.instance as NotesSource;
          },
          model,
        });
    } finally {
      await runtime.close();
    }
  } finally {
    await file.close();
  }
}

// Durable jobs resume after a restart. A slow round never overlaps the next one.
export function startComparisons(
  mechanism: AdapterMechanism,
  home: HomePath,
  slugs: Slug[],
  hooks: ComparisonHooks = {},
) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout;
  async function tick() {
    for (const slug of slugs) {
      if (controller.signal.aborted) return;
      try {
        await poll(mechanism, home, slug, controller.signal, hooks);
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
