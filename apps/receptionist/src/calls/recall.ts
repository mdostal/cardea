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
  mayHoldPrivate,
  memoryPart,
  REMEMBERED_MAX_CHARS,
  type Turn,
} from '@cardea/conversation';
import { earlierConversationItem } from '../screening/memory-items.js';
import type { ConversationMemory } from './memory-seam.js';
import { passageAbout } from './passage.js';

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
  /** The contact's last kept conversation, from the receptionist's own file. */
  last(contact: ContactRef): Promise<LastConversation | undefined>;
  /** The `memory` numbers as stored now; read once per conversation. */
  settings(): Promise<RecallNumbers>;
  /** Told when a search was too late or failed. Never what was said or found. */
  skipped?(sessionId: string, why: RecallSkipped): void;
}

/** The engine's `rememberedContext` hook for one conversation. */
export type RecallHook = (turn: Turn) => Promise<readonly ContentPart[]>;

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
  const { memory } = deps;
  const searches = memory.recall !== undefined && recall_max_chars > 0;
  if (!searches && (await last) === undefined) return undefined;

  /** The passages that fit, best first. */
  const search = async (said: string): Promise<string[]> => {
    if (!searches || said === '') return [];
    const whole = await last;
    const found =
      (await memory.recall?.(contact, said, {
        limit: FOUND_MAX,
        ...(whole === undefined ? {} : { excludeConversation: whole.id }),
      })) ?? [];
    let left = Math.min(recall_max_chars, REMEMBERED_MAX_CHARS - (whole?.item.length ?? 0));
    const items: string[] = [];
    for (const { day, text } of found) {
      const room = Math.min(PASSAGE_MAX_CHARS, left - earlierConversationItem(day, '').length);
      if (room < PASSAGE_MIN_CHARS) break;
      const item = earlierConversationItem(day, passageAbout(text, said, room));
      items.push(item);
      left -= item.length;
    }
    return items;
  };

  return async (turn) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<RecallSkipped>((resolve) => {
      timer = setTimeout(() => resolve('late'), recall_wait_ms);
    });
    const found = search(saidIn(turn)).catch((): RecallSkipped => 'failed');
    const result = await Promise.race([found, late]);
    clearTimeout(timer);
    if (typeof result === 'string') deps.skipped?.(sessionId, result);
    const whole = await Promise.race([last, Promise.resolve(undefined)]);
    return [...(whole === undefined ? [] : [whole.item]), ...(typeof result === 'string' ? [] : result)].map((item) =>
      memoryPart(item),
    );
  };
}
