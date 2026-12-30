// Hands finished calls to the memory's search of earlier conversations (M6-03). Only a call of a caller
// the carrier vouched for, and only its kept turns. A call that was handed over has a row in
// `conversation_index`; one without a row, from before this version or cut short, is handed over at the
// next start.
//
// The turns are read from the receptionist's own file at that moment, and looked for again after the
// write: an erase or a retention sweep that ran meanwhile wins.
import type { ContactRef } from '@cardea/conversation';
import { conversationTexts } from '@cardea/conversation/public';
import type { EmbeddingsAdapter } from '../contracts/embeddings.js';
import { isErased } from '../data-handling/pending.js';
import type { Store } from '../store/sqlite.js';
import { HAS_TURNS, VOUCHED } from './card-queue.js';
import { inTurn } from './in-turn.js';
import { type ConversationMemory, NoConversationsError } from './memory-seam.js';
import type { LastConversation } from './recall.js';
import { callsNeedingVectors, chunkTurns, removeConversationVectors, writeConversationVectors } from './vectors.js';

export interface RecallIndexDeps {
  /** The receptionist's own file. */
  store: Store;
  /** Optional install-wide memory store (`<home>/install/memory.db`, D58). */
  installMemory?: Store;
  receptionistId: string;
  memory: Omit<ConversationMemory, 'recall'>;
  /** Optional embeddings adapter for indexing passage vectors alongside word search. */
  embeddings?(): Promise<EmbeddingsAdapter | undefined>;
  /** The receptionist's own fixed lines: the same in every call, so nothing to find one by. */
  fixedLines?(): Promise<readonly string[]>;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
  signal?: AbortSignal;
}

export interface RecallIndex {
  /** Hands one finished call over. Never rejects. */
  add(callId: string): Promise<void>;
  /** Every kept, vouched-for call that was not handed over yet, oldest first. Never rejects. */
  catchUp(): Promise<void>;
}

/** After this many failures in a row the rest waits for the next start. */
const FAILURES_MAX = 3;

const NOT_INDEXED = `not exists (select 1 from conversation_index i where i.call_id = c.id)`;

/** The line (in-turn.ts) that writes and removes conversations of one receptionist. */
export const indexLine = (receptionistId: string): string => `${receptionistId}:conversations`;

/** True when a kept call waits to be handed to the search. */
export async function hasUnindexed(store: Store): Promise<boolean> {
  const row = await store.get(
    `select 1 as found from calls c where ${VOUCHED} and ${HAS_TURNS} and ${NOT_INDEXED} limit 1`,
  );
  return row !== undefined;
}

interface KeptTurn {
  role: 'party' | 'assistant' | 'operator';
  text: string;
}

/** A call's kept turns from the caller's first words on, each as said by the caller or to them. */
async function keptTurns(store: Store, callId: string, leaveOut: ReadonlySet<string> = new Set()) {
  // What a meeting service wrote down is the operator's only (PANT-4312): no receptionist remembers it.
  const turns = await store.all<KeptTurn>(
    'select role, text from call_turns where call_id = ? and source is null order by idx',
    [callId],
  );
  const first = turns.findIndex((turn) => turn.role === 'party');
  if (first === -1) return [];
  return turns
    .slice(first)
    .filter((turn) => turn.role === 'party' || !leaveOut.has(turn.text.trim()))
    .map((turn) => ({ role: turn.role === 'party' ? ('party' as const) : ('assistant' as const), text: turn.text }));
}

/** The contact's last call with a kept transcript, as text. */
export async function lastConversation(store: Store, contact: ContactRef): Promise<LastConversation | undefined> {
  const call = await store.get<{ id: string; started_at: string }>(
    `select c.id, c.started_at from calls c where c.contact_id = ? and ${VOUCHED} and ${HAS_TURNS}
      order by c.ended_at desc, c.id desc limit 1`,
    [contact.contactId],
  );
  if (call === undefined) return undefined;
  const { text } = conversationTexts(await keptTurns(store, call.id));
  return { id: call.id, day: call.started_at.slice(0, 10), text };
}

export function createRecallIndex(deps: RecallIndexDeps): RecallIndex {
  const { store, memory, receptionistId } = deps;
  const vectorStore = deps.installMemory ?? store;
  const warn = deps.warn ?? (() => {});

  const handOver = async (callId: string, leaveOut: ReadonlySet<string>): Promise<void> => {
    const call = await store.get<{
      contact_id: string;
      caller_assurance: ContactRef['assurance'];
      started_at: string;
      channel_id: string;
    }>(
      `select c.contact_id, c.caller_assurance, c.started_at, c.channel_id from calls c
        where c.id = ? and ${VOUCHED} and ${HAS_TURNS} and ${NOT_INDEXED}`,
      [callId],
    );
    if (call === undefined) return;
    const person = { id: callId, contactId: call.contact_id };
    if (await isErased(store, person)) return;
    await memory.putConversation?.(
      { contactId: call.contact_id, assurance: call.caller_assurance },
      {
        conversationId: callId,
        startedAt: call.started_at,
        channel: call.channel_id,
        turns: await keptTurns(store, callId, leaveOut),
        sourceReceptionistId: receptionistId,
      },
    );
    // An erase or a sweep in another process may have run between the read and the write.
    const erased = await isErased(store, person);
    if (erased || (await keptTurns(store, callId)).length === 0) {
      await memory.removeConversation?.(callId);
      return;
    }
    await store.run('insert or ignore into conversation_index (call_id) values (?)', [callId]);
    if (deps.installMemory !== undefined) {
      await deps.installMemory.run(
        'insert or ignore into conversation_index (call_id, contact_id, source_receptionist_id) values (?, ?, ?)',
        [callId, call.contact_id, receptionistId],
      );
    }
  };

  const embedCall = async (
    callId: string,
    leaveOut: ReadonlySet<string>,
    adapter: EmbeddingsAdapter,
  ): Promise<void> => {
    const call = await store.get<{
      contact_id: string;
      started_at: string;
    }>(
      `select c.contact_id, c.started_at from calls c
        where c.id = ? and ${VOUCHED} and ${HAS_TURNS}`,
      [callId],
    );
    if (call === undefined) return;
    const person = { id: callId, contactId: call.contact_id };
    if (await isErased(store, person)) return;
    const passages = chunkTurns(await keptTurns(store, callId, leaveOut));
    if (passages.length === 0) return;
    const res = await adapter.embed({
      texts: passages,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    await writeConversationVectors(vectorStore, {
      callId,
      contactId: call.contact_id,
      sourceReceptionistId: receptionistId,
      day: call.started_at.slice(0, 10),
      model: adapter.model,
      passages,
      vectors: res.vectors,
    });
    // An erase or a sweep in another process may have run between the read and the write.
    const erased = await isErased(store, person);
    if (erased || (await keptTurns(store, callId)).length === 0) {
      await removeConversationVectors(vectorStore, callId);
    }
  };

  const failed = (error: unknown): void => {
    if (deps.signal?.aborted === true) return;
    warn(error, 'a conversation could not be added to the search of earlier ones; the next start tries again');
  };

  const embedAll = async (which: (model: string) => Promise<readonly string[]>): Promise<void> => {
    if (deps.embeddings === undefined) return;
    let adapter: EmbeddingsAdapter | undefined;
    try {
      adapter = await deps.embeddings();
    } catch (error) {
      failed(error);
      return;
    }
    if (adapter === undefined) return;
    const resolved = adapter;
    try {
      await inTurn(indexLine(receptionistId), async () => {
        const fixed = await deps.fixedLines?.().catch(() => []);
        const leaveOut = new Set((fixed ?? []).map((line) => line.trim()));
        let failures = 0;
        for (const callId of await which(resolved.model)) {
          if (deps.signal?.aborted === true) return;
          try {
            await embedCall(callId, leaveOut, resolved);
            failures = 0;
          } catch (error) {
            if (++failures === FAILURES_MAX) throw error;
            failed(error);
          }
        }
      });
    } catch (error) {
      failed(error);
    }
  };

  /** Hands the calls `which` names over, one after the other. Resolves whatever happens. */
  const handAll = async (which: () => Promise<readonly string[]>): Promise<void> => {
    if (memory.putConversation === undefined) return;
    try {
      await inTurn(indexLine(receptionistId), async () => {
        const fixed = await deps.fixedLines?.().catch(() => []);
        const leaveOut = new Set((fixed ?? []).map((line) => line.trim()));
        let failures = 0;
        for (const callId of await which()) {
          if (deps.signal?.aborted === true) return;
          try {
            await handOver(callId, leaveOut);
            failures = 0;
          } catch (error) {
            if (error instanceof NoConversationsError) return;
            // One call must not keep the others out; a memory that is down fails for all of them.
            if (++failures === FAILURES_MAX) throw error;
            failed(error);
          }
        }
      });
    } catch (error) {
      failed(error);
    }
  };

  return {
    add: async (callId) => {
      await handAll(async () => [callId]);
      await embedAll(async () => [callId]);
    },
    catchUp: async () => {
      await handAll(async () => {
        const rows = await store.all<{ id: string }>(
          `select c.id from calls c where ${VOUCHED} and ${HAS_TURNS} and ${NOT_INDEXED} order by c.ended_at, c.id`,
        );
        return rows.map((row) => row.id);
      });
      await embedAll((model) => callsNeedingVectors(store, model, vectorStore));
    },
  };
}
