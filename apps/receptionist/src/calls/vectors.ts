// Passage chunking, vector storage, and in-process cosine search in `cardea.db` (m6-embeddings).
// One caller has hundreds of passages, not millions: no vector database and no native module.
// Memory rules: only carrier_attested / verified contacts are indexed or searched, and only their own rows.
import { type ContactRef, mayHoldPrivate } from '@cardea/conversation';
import type { Store } from '../store/sqlite.js';
import { HAS_TURNS, VOUCHED } from './card-queue.js';

/** Default turns per passage when cutting a transcript for embeddings. */
export const DEFAULT_TURNS_PER_PASSAGE = 4;
/** Soft character cap per passage so each passage stays focused. */
export const DEFAULT_PASSAGE_MAX_CHARS = 1200;
/** Minimum cosine similarity for a passage to count as a meaning match. */
export const DEFAULT_MIN_SCORE = 0.25;

export interface TurnText {
  readonly role: 'party' | 'assistant';
  readonly text: string;
}

export interface VectorRecallHit {
  readonly conversationId: string;
  readonly day: string;
  readonly text: string;
  readonly score: number;
}

/** Cuts a call's kept turns into passages of a few turns each. */
export function chunkTurns(
  turns: readonly TurnText[],
  opts: { turnsPerPassage?: number; maxChars?: number } = {},
): string[] {
  const turnsPerPassage = opts.turnsPerPassage ?? DEFAULT_TURNS_PER_PASSAGE;
  const maxChars = opts.maxChars ?? DEFAULT_PASSAGE_MAX_CHARS;
  const passages: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const turn of turns) {
    const trimmed = turn.text.trim();
    if (trimmed === '') continue;
    const line = `${turn.role === 'party' ? 'Caller' : 'Assistant'}: ${trimmed}`;
    const nextLen = currentLen === 0 ? line.length : currentLen + 1 + line.length;
    if (current.length > 0 && (current.length >= turnsPerPassage || nextLen > maxChars)) {
      passages.push(current.join('\n'));
      current = [];
      currentLen = 0;
    }
    current.push(line);
    currentLen = currentLen === 0 ? line.length : currentLen + 1 + line.length;
  }
  if (current.length > 0) passages.push(current.join('\n'));
  return passages;
}

/** Serializes a Float32Array into a standalone Uint8Array (little-endian IEEE 754 float32). */
export function encodeVector(vec: Float32Array): Uint8Array {
  const buf = new ArrayBuffer(vec.length * 4);
  const view = new DataView(buf);
  for (let i = 0; i < vec.length; i++) view.setFloat32(i * 4, vec[i] ?? 0, true);
  return new Uint8Array(buf);
}

/** Deserializes a stored BLOB back into a Float32Array. */
export function decodeVector(blob: Uint8Array): Float32Array {
  const count = Math.floor(blob.byteLength / 4);
  const view = new DataView(blob.buffer, blob.byteOffset, count * 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Cosine similarity in [-1, 1]; returns 0 on dimension mismatch or zero-norm vectors. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

async function hasSourceReceptionistColumn(store: Store): Promise<boolean> {
  const cols = await store.all<{ name: string }>('pragma table_info(conversation_vectors)');
  return cols.some((col) => col.name === 'source_receptionist_id');
}

/** Replaces all stored passage vectors for one call in a single transaction. */
export async function writeConversationVectors(
  store: Store,
  input: {
    callId: string;
    contactId: string;
    sourceReceptionistId?: string;
    day: string;
    model: string;
    passages: readonly string[];
    vectors: readonly Float32Array[];
  },
): Promise<void> {
  const withSource = await hasSourceReceptionistColumn(store);
  await store.transaction(async (tx) => {
    await tx.run('delete from conversation_vectors where call_id = ?', [input.callId]);
    for (let i = 0; i < input.passages.length; i++) {
      const passage = input.passages[i];
      const vector = input.vectors[i];
      if (passage === undefined || vector === undefined) continue;
      if (withSource) {
        await tx.run(
          `insert into conversation_vectors (call_id, passage_idx, contact_id, source_receptionist_id, day, model, passage, vector)
           values (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.callId,
            i,
            input.contactId,
            input.sourceReceptionistId ?? '',
            input.day,
            input.model,
            passage,
            encodeVector(vector),
          ],
        );
      } else {
        await tx.run(
          `insert into conversation_vectors (call_id, passage_idx, contact_id, day, model, passage, vector)
           values (?, ?, ?, ?, ?, ?, ?)`,
          [input.callId, i, input.contactId, input.day, input.model, passage, encodeVector(vector)],
        );
      }
    }
  });
}

/** Removes all stored passage vectors for one call. */
export async function removeConversationVectors(store: Store, callId: string): Promise<void> {
  await store.run('delete from conversation_vectors where call_id = ?', [callId]);
}

/**
 * Searches one contact's own passage vectors produced by `model`, returning the best-matching
 * passage per conversation, highest similarity first.
 */
export async function searchConversationVectors(
  store: Store,
  opts: {
    contact: ContactRef;
    model: string;
    queryVector: Float32Array;
    limit: number;
    excludeConversation?: string;
    sourceReceptionistId?: string;
    minScore?: number;
  },
): Promise<VectorRecallHit[]> {
  if (!mayHoldPrivate(opts.contact) || opts.limit <= 0 || opts.queryVector.length === 0) return [];
  const minScore = opts.minScore ?? DEFAULT_MIN_SCORE;
  const params: unknown[] = [opts.contact.contactId, opts.model];
  let where = 'where contact_id = ? and model = ?';
  if (opts.excludeConversation !== undefined) {
    where += ' and call_id != ?';
    params.push(opts.excludeConversation);
  }
  if (opts.sourceReceptionistId !== undefined && (await hasSourceReceptionistColumn(store))) {
    where += ' and source_receptionist_id = ?';
    params.push(opts.sourceReceptionistId);
  }
  const rows = await store.all<{ call_id: string; day: string; passage: string; vector: Uint8Array }>(
    `select call_id, day, passage, vector from conversation_vectors ${where}`,
    params,
  );

  const bestByCall = new Map<string, VectorRecallHit>();
  for (const row of rows) {
    const score = cosineSimilarity(opts.queryVector, decodeVector(row.vector));
    if (score < minScore) continue;
    const existing = bestByCall.get(row.call_id);
    if (existing === undefined || score > existing.score) {
      bestByCall.set(row.call_id, {
        conversationId: row.call_id,
        day: row.day,
        text: row.passage,
        score,
      });
    }
  }
  return [...bestByCall.values()].sort((a, b) => b.score - a.score).slice(0, opts.limit);
}

/** Vouched-for calls with kept turns that have no vectors for `model` yet, oldest first. */
export async function callsNeedingVectors(store: Store, model: string, vectorStore?: Store): Promise<string[]> {
  if (vectorStore !== undefined && vectorStore !== store) {
    const calls = await store.all<{ id: string }>(
      `select c.id from calls c where ${VOUCHED} and ${HAS_TURNS} order by c.ended_at, c.id`,
    );
    if (calls.length === 0) return [];
    const existing = new Set(
      (
        await vectorStore.all<{ call_id: string }>(
          'select distinct call_id from conversation_vectors where model = ?',
          [model],
        )
      ).map((r) => r.call_id),
    );
    return calls.map((c) => c.id).filter((id) => !existing.has(id));
  }
  const rows = await store.all<{ id: string }>(
    `select c.id from calls c
     where ${VOUCHED} and ${HAS_TURNS}
       and not exists (
         select 1 from conversation_vectors v where v.call_id = c.id and v.model = ?
       )
     order by c.ended_at, c.id`,
    [model],
  );
  return rows.map((row) => row.id);
}
