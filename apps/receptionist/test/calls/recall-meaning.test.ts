// M6.50 & M6.51: Search by meaning alongside word search in `recall.ts` and `recall-index.ts`.
// Invented text only; no network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContactRef, MemoryCapability, Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { type RecallSkipped, startRecall } from '../../src/calls/recall.js';
import { createRecallIndex } from '../../src/calls/recall-index.js';
import { type EmbeddingsAdapter, EmbeddingsError } from '../../src/contracts/embeddings.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function setupEnv(): Promise<{ store: Store; memory: MemoryCapability; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-m650-'));
  tempDirs.push(dir);
  const store = await openStore(join(dir, 'cardea.db'));
  await migrate(store, RECEPTIONIST_MIGRATIONS);
  const memory = (await memoryBuiltin.create(
    {
      id: 'rec-meaning',
      displayName: 'Meaning Test',
      dir,
      secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
      storage: createSqliteScopeStorage(store, memoryBuiltin.id),
    },
    {},
  )) as MemoryCapability;
  return { store, memory, dir };
}

async function insertCall(
  store: Store,
  opts: {
    id: string;
    contactId: string;
    assurance?: ContactRef['assurance'];
    startedAt: string;
    turns: Array<{ role: 'party' | 'assistant'; text: string }>;
  },
): Promise<void> {
  await store.run(
    `insert into calls (id, started_at, ended_at, contact_id, caller_assurance, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state)
     values (?, ?, ?, ?, ?, 'channel.phone-twilio', 'runtime.test', 'llm.test', 'hash', 'ended', '{}', '{}', 'off')`,
    [opts.id, opts.startedAt, opts.startedAt, opts.contactId, opts.assurance ?? 'carrier_attested'],
  );
  for (let i = 0; i < opts.turns.length; i++) {
    const t = opts.turns[i];
    if (!t) continue;
    await store.run('insert into call_turns (call_id, idx, role, text) values (?, ?, ?, ?)', [
      opts.id,
      i,
      t.role,
      t.text,
    ]);
  }
}

/** Deterministic offline semantic embedder: maps "printer proof" and "test print" to the same concept axis. */
function makeSemanticEmbedder(model = 'embeddings.openai:text-embedding-3-small'): EmbeddingsAdapter {
  const embedOne = (text: string): Float32Array => {
    const lower = text.toLowerCase();
    const printConcept =
      lower.includes('printer proof') || lower.includes('test print') || lower.includes('color proof') ? 1 : 0;
    const deskConcept = lower.includes('walnut desk') || lower.includes('wooden table') ? 1 : 0;
    const weatherConcept = lower.includes('weather') || lower.includes('forecast') ? 1 : 0;
    return new Float32Array([printConcept, deskConcept, weatherConcept, 0.01]);
  };
  return {
    id: model.split(':')[0] ?? 'embeddings.openai',
    model,
    async embed(req) {
      const vectors = req.texts.map(embedOne);
      return { vectors, model, dimensions: 4 };
    },
  };
}

const makeTurn = (
  text: string,
  contact: ContactRef = { contactId: 'contact-alice', assurance: 'carrier_attested' },
): Turn => ({
  sessionId: 'sess-turn',
  contact,
  modality: 'text',
  parts: [{ type: 'text', text, origin: 'party' }],
});

describe('M6.50 search by meaning finds reworded earlier calls', () => {
  it('finds an earlier call about a printer proof when the caller asks about the test print, while words alone do not', async () => {
    const { store, memory } = await setupEnv();
    try {
      const contact: ContactRef = { contactId: 'contact-alice', assurance: 'carrier_attested' };
      await insertCall(store, {
        id: 'call-proof',
        contactId: contact.contactId,
        startedAt: '2026-09-01T10:00:00.000Z',
        turns: [
          { role: 'party', text: 'Please check on the printer proof for the autumn brochure.' },
          { role: 'assistant', text: 'I will note that you asked about the printer proof.' },
        ],
      });
      await insertCall(store, {
        id: 'call-weather',
        contactId: contact.contactId,
        startedAt: '2026-09-05T10:00:00.000Z',
        turns: [{ role: 'party', text: 'Lovely weather today, just confirming my address.' }],
      });

      const embedder = makeSemanticEmbedder();
      const index = createRecallIndex({
        store,
        receptionistId: 'rec-meaning',
        memory,
        embeddings: async () => embedder,
      });
      await index.add('call-proof');
      await index.add('call-weather');

      // Words alone do not find "printer proof" when asking about "test print".
      const wordsOnly = await startRecall(
        {
          memory,
          last: async () => undefined,
          settings: async () => ({ recall_max_chars: 4000, last_call_max_chars: 0, recall_wait_ms: 150 }),
        },
        { sessionId: 'sess-words', contact },
      );
      const wordParts = await wordsOnly?.(makeTurn('Has the test print arrived yet?'));
      expect(wordParts).toEqual([]);

      // With embeddings, "test print" finds the "printer proof" call, delivered as origin: "memory".
      const withMeaning = await startRecall(
        {
          memory,
          vectors: { store, embeddings: async () => embedder },
          last: async () => undefined,
          settings: async () => ({ recall_max_chars: 4000, last_call_max_chars: 0, recall_wait_ms: 150 }),
        },
        { sessionId: 'sess-meaning', contact },
      );
      const meaningParts = await withMeaning?.(makeTurn('Has the test print arrived yet?'));
      expect(meaningParts).toHaveLength(1);
      expect(meaningParts?.[0]?.origin).toBe('memory');
      expect(meaningParts?.[0]?.type === 'text' ? meaningParts[0].text : '').toContain('printer proof');

      // When both word search and meaning search match, the call appears once (no duplicates).
      const bothParts = await withMeaning?.(makeTurn('What happened with my printer proof?'));
      expect(bothParts).toHaveLength(1);

      // Switching to a different embedding model makes old vectors unusable until catchUp re-embeds them.
      const newModel = makeSemanticEmbedder('embeddings.google:text-embedding-004');
      const withNewModel = await startRecall(
        {
          memory,
          vectors: { store, embeddings: async () => newModel },
          last: async () => undefined,
          settings: async () => ({ recall_max_chars: 4000, last_call_max_chars: 0, recall_wait_ms: 150 }),
        },
        { sessionId: 'sess-new-model', contact },
      );
      expect(await withNewModel?.(makeTurn('Has the test print arrived yet?'))).toEqual([]);
      // Words still work while re-embedding has not run yet.
      expect(await withNewModel?.(makeTurn('printer proof'))).toHaveLength(1);

      // Background catchUp re-embeds for the new model.
      const reindex = createRecallIndex({
        store,
        receptionistId: 'rec-meaning',
        memory,
        embeddings: async () => newModel,
      });
      await reindex.catchUp();
      expect(await withNewModel?.(makeTurn('Has the test print arrived yet?'))).toHaveLength(1);
    } finally {
      await store.close();
    }
  });
});

describe('M6.51 provider down falls back to words and the call goes on', () => {
  it('returns word-search results and does not emit memory.skipped when the embeddings provider fails', async () => {
    const { store, memory } = await setupEnv();
    try {
      const contact: ContactRef = { contactId: 'contact-bob', assurance: 'carrier_attested' };
      await insertCall(store, {
        id: 'call-desk',
        contactId: contact.contactId,
        startedAt: '2026-09-02T10:00:00.000Z',
        turns: [{ role: 'party', text: 'My walnut desk order number is 4711.' }],
      });

      const index = createRecallIndex({
        store,
        receptionistId: 'rec-meaning',
        memory,
      });
      await index.add('call-desk');

      const downEmbedder: EmbeddingsAdapter = {
        id: 'embeddings.openai',
        model: 'embeddings.openai:text-embedding-3-small',
        async embed() {
          throw new EmbeddingsError('embeddings.openai', 'network', 'embeddings.openai: network error', {
            retryable: true,
          });
        },
      };

      const skipped: RecallSkipped[] = [];
      const hook = await startRecall(
        {
          memory,
          vectors: { store, embeddings: async () => downEmbedder },
          last: async () => undefined,
          settings: async () => ({ recall_max_chars: 4000, last_call_max_chars: 0, recall_wait_ms: 150 }),
          skipped: (_sessionId, why) => skipped.push(why),
        },
        { sessionId: 'sess-down', contact },
      );

      const parts = await hook?.(makeTurn('What was my walnut desk order number?'));
      expect(parts).toHaveLength(1);
      expect(parts?.[0]?.type === 'text' ? parts[0].text : '').toContain('4711');
      expect(skipped).toEqual([]);
    } finally {
      await store.close();
    }
  });
});
