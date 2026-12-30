// What an earlier conversation adds to a turn (M6-03). Before each model turn the host searches the
// caller's earlier conversations for what the caller just said. It runs in code on every turn, not as a
// tool the model may forget to call.
//
// - Only for a caller the carrier vouches for, and only that caller's own conversations.
// - Everything found is data of origin `memory`, named as the fixed rules name it (memory-items.ts).
// - The caller never waits for it: after `waitMs` the turn goes on with what is there, and `skipped` says so.
import {
  type ContactRef,
  type ContentPart,
  type EarlyAsk,
  mayHoldPrivate,
  memoryPart,
  REMEMBERED_MAX_CHARS,
  type Turn,
} from '@cardea/conversation';
import type { EmbeddingsAdapter } from '../contracts/embeddings.js';
import { earlierConversationItem } from '../screening/memory-items.js';
import type { Store } from '../store/sqlite.js';
import type { ConversationMemory } from './memory-seam.js';
import { passageAbout } from './passage.js';
import { searchConversationVectors, type VectorRecallHit } from './vectors.js';

/** The most one passage may take, so that one long conversation leaves room for others. */
const PASSAGE_MAX_CHARS = 1500;
/** Less than this is no use to anybody. */
const PASSAGE_MIN_CHARS = 200;
/** How many conversations one search may find; the characters are the real limit. */
const FOUND_MAX = 20;

/** Why a turn was answered without a search of the earlier conversations. */
export type RecallSkipped = 'late' | 'failed';

/** The caller's last conversation as it is kept: one line per turn, `Caller: …` or `Assistant: …`. */
export interface LastConversation {
  id: string;
  day: string;
  text: string;
}

/** The numbers of the search: how much of earlier conversations and of the last one, in characters, and how long it may take. */
export interface RecallNumbers {
  recall_max_chars: number;
  last_call_max_chars: number;
  recall_wait_ms: number;
}

export interface RecallDeps {
  memory: Pick<ConversationMemory, 'recall'>;
  /** Optional vector search over `cardea.db` using the configured embeddings adapter. */
  vectors?: {
    store: Store;
    embeddings(): Promise<EmbeddingsAdapter | undefined>;
  };
  /** The contact's last kept conversation, from the receptionist's own file. */
  last(contact: ContactRef): Promise<LastConversation | undefined>;
  /** The `memory` numbers as stored now; read once per conversation. */
  settings(): Promise<RecallNumbers>;
  /** Receptionist id, used to restrict recall when `callers.shared_memory` is off. */
  receptionistId?: string;
  /** Returns whether `callers.shared_memory` is enabled (default true per D58). */
  sharedMemory?: () => Promise<boolean>;
  /** Told when a search was too late or failed. Never what was said or found. */
  skipped?(sessionId: string, why: RecallSkipped): void;
}

/**
 * The caller's last conversation as text, for code to count with (PANT-4292): by the rules of `startRecall`, so
 * only for a caller the carrier vouches for, from this receptionist's own calls, and nothing while the last
 * conversation is switched off.
 */
export async function lastConversationText(deps: RecallDeps, contact: ContactRef): Promise<string | undefined> {
  if (!mayHoldPrivate(contact)) return undefined;
  if ((await deps.settings()).last_call_max_chars === 0) return undefined;
  return (await deps.last(contact))?.text;
}

/** The engine's `rememberedContext` hook for one conversation. */
/** `early`: an early model call's search (PANT-3435); it reports nothing, since the turn may never use it. */
export type RecallHook = (turn: Turn, early?: EarlyAsk) => Promise<readonly ContentPart[]>;

const saidIn = (turn: Turn): string =>
  turn.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ')
    .trim();

/** The search for one conversation, or undefined for a caller nothing is remembered of. */
export async function startRecall(
  deps: RecallDeps,
  session: { sessionId: string; contact: ContactRef },
): Promise<RecallHook | undefined> {
  const { sessionId, contact } = session;
  if (!mayHoldPrivate(contact)) return undefined;
  const { last_call_max_chars, recall_max_chars, recall_wait_ms } = await deps.settings();
  const shared = deps.sharedMemory === undefined ? true : await deps.sharedMemory();
  const sourceFilter =
    !shared && deps.receptionistId !== undefined ? { sourceReceptionistId: deps.receptionistId } : {};

  // Read while the greeting is spoken. Without it the search still runs.
  const last: Promise<{ id: string; item: string } | undefined> =
    last_call_max_chars === 0
      ? Promise.resolve(undefined)
      : deps.last(contact).then(
          (found) => {
            if (found === undefined) return undefined;
            const item = earlierConversationItem(found.day, found.text);
            return item.length > last_call_max_chars ? undefined : { id: found.id, item };
          },
          () => undefined,
        );
  const { memory, vectors } = deps;
  const searches = (memory.recall !== undefined || vectors !== undefined) && recall_max_chars > 0;
  if (!searches && (await last) === undefined) return undefined;

  type WordHit = { conversationId: string; day: string; text: string };

  const formatHits = (
    said: string,
    whole: { id: string; item: string } | undefined,
    wordHits: readonly WordHit[],
    vectorHits: readonly VectorRecallHit[],
  ): string[] => {
    let left = Math.min(recall_max_chars, REMEMBERED_MAX_CHARS - (whole?.item.length ?? 0));
    const items: string[] = [];
    const seen = new Set<string>(whole === undefined ? [] : [whole.id]);

    for (const hit of wordHits) {
      if (seen.has(hit.conversationId)) continue;
      seen.add(hit.conversationId);
      const room = Math.min(PASSAGE_MAX_CHARS, left - earlierConversationItem(hit.day, '').length);
      if (room < PASSAGE_MIN_CHARS) break;
      const item = earlierConversationItem(hit.day, passageAbout(hit.text, said, room));
      items.push(item);
      left -= item.length;
    }

    for (const hit of vectorHits) {
      if (seen.has(hit.conversationId)) continue;
      seen.add(hit.conversationId);
      const room = Math.min(PASSAGE_MAX_CHARS, left - earlierConversationItem(hit.day, '').length);
      if (room < PASSAGE_MIN_CHARS) break;
      const passage = hit.text.length <= room ? hit.text : hit.text.slice(0, room);
      const item = earlierConversationItem(hit.day, passage);
      items.push(item);
      left -= item.length;
    }

    return items;
  };

  /** Runs word and meaning searches in parallel within `recall_wait_ms`. */
  const search = async (said: string): Promise<string[] | RecallSkipped> => {
    if (!searches || said === '') return [];
    const whole = await last;
    const exclude = whole === undefined ? {} : { excludeConversation: whole.id };

    let wordSettled: { ok: true; hits: readonly WordHit[] } | { ok: false } | undefined;
    const wordPromise: Promise<void> =
      memory.recall === undefined
        ? Promise.resolve().then(() => {
            wordSettled = { ok: true, hits: [] };
          })
        : memory.recall(contact, said, { limit: FOUND_MAX, ...exclude, ...sourceFilter }).then(
            (hits) => {
              wordSettled = { ok: true, hits };
            },
            () => {
              wordSettled = { ok: false };
            },
          );

    let vectorHits: VectorRecallHit[] = [];
    const vectorPromise: Promise<void> =
      vectors === undefined
        ? Promise.resolve()
        : (async () => {
            try {
              const adapter = await vectors.embeddings();
              if (adapter === undefined) return;
              const res = await adapter.embed({ texts: [said], timeoutMs: recall_wait_ms });
              const queryVector = res.vectors[0];
              if (queryVector === undefined) return;
              vectorHits = await searchConversationVectors(vectors.store, {
                contact,
                model: adapter.model,
                queryVector,
                limit: FOUND_MAX,
                ...exclude,
                ...sourceFilter,
              });
            } catch {
              // Provider down or late: fall back to words alone without failing the turn.
            }
          })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), recall_wait_ms);
    });
    const outcome = await Promise.race([Promise.all([wordPromise, vectorPromise]).then(() => 'done' as const), late]);
    clearTimeout(timer);

    if (wordSettled === undefined) {
      // Word search did not finish in time.
      return vectorHits.length > 0 ? formatHits(said, whole, [], vectorHits) : 'late';
    }
    if (!wordSettled.ok) {
      return vectorHits.length > 0 ? formatHits(said, whole, [], vectorHits) : 'failed';
    }
    // Word search succeeded; join with whatever vector hits arrived before the deadline.
    if (outcome === 'late' && memory.recall === undefined && vectorHits.length === 0) return 'late';
    return formatHits(said, whole, wordSettled.hits, vectorHits);
  };

  return async (turn, early) => {
    const result = await search(saidIn(turn)).catch((): RecallSkipped => 'failed');
    if (typeof result === 'string' && early === undefined) deps.skipped?.(sessionId, result);
    const whole = await Promise.race([last, Promise.resolve(undefined)]);
    return [...(whole === undefined ? [] : [whole.item]), ...(typeof result === 'string' ? [] : result)].map((item) =>
      memoryPart(item),
    );
  };
}
