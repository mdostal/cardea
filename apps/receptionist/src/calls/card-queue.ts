// Runs the card updates of one receptionist (M6-02). A finished, vouched-for call with kept turns has a
// `card_updates` row, written in the call's own transaction, so an update that was cut short, by a
// failing model or by the process ending, is found again at the next start and tried once more.
//
// Two rules hold everything here together:
// - one update at a time per receptionist: two calls that end together are applied one after the other;
// - what is written is checked against what is stored at that moment: an erase that ran or started while
//   the model was thinking wins, so a person who was erased stays erased.
import type { ContactRef, LlmAdapter, MemoryCapability } from '@cardea/conversation';
import { ERASE_PENDING_KEY } from '../data-handling/pending.js';
import type { Store } from '../store/sqlite.js';
import { applyChanges, CARD_KEY, type CallerCard, EMPTY_CARD, readCard, withoutCalls } from './card.js';
import { updateCard } from './card-update.js';
import { LAST_CALL_KEY } from './memory-writer.js';
import type { StoredTurn } from './records.js';

/** An update is tried when the call ends and once more at the next start. */
const ATTEMPTS_MAX = 2;

/** The part of the memory contract the card needs; `forget` when the adapter has it. */
export type CardMemory = Pick<MemoryCapability, 'put' | 'get' | 'forget'>;

export interface CardQueueDeps {
  /** The receptionist's own file. */
  store: Store;
  receptionistId: string;
  memory: CardMemory;
  llm(): Promise<LlmAdapter>;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
  /** Aborts a running model call, for a process that ends. The update is then done at the next start. */
  signal?: AbortSignal;
}

export interface CardQueue {
  /** Puts one finished call on its caller's card, after whatever is running. Never rejects. */
  run(callId: string): Promise<void>;
  /** Everything an earlier run left waiting. Called once, at start. Never rejects. */
  resume(): Promise<void>;
  /** The kept, vouched-for calls that are on no card yet, oldest first. */
  missing(): Promise<string[]>;
  /** Puts `missing()` on the cards, oldest first. */
  build(): Promise<{ done: number; failed: number }>;
  /** Takes off the cards what only calls without a transcript said. Returns how many cards changed. */
  expire(): Promise<number>;
}

interface JobRow {
  call_id: string;
  contact_id: string;
  caller_assurance: ContactRef['assurance'];
  ended_at: string;
  state: string;
  attempts: number;
}

type Outcome = 'done' | 'failed' | 'gone';

/** The last update of each receptionist in this process: phone, chat and an operation wait for each other. */
const running = new Map<string, Promise<unknown>>();

function inTurn<T>(receptionistId: string, work: () => Promise<T>): Promise<T> {
  const next = (running.get(receptionistId) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  running.set(receptionistId, settled);
  void settled.then(() => {
    if (running.get(receptionistId) === settled) running.delete(receptionistId);
  });
  return next;
}

const VOUCHED = `c.caller_assurance in ('carrier_attested', 'verified')`;
const HAS_TURNS = `exists (select 1 from call_turns t where t.call_id = c.id and t.role = 'party')`;
const PRIVATE = { visibility: 'private', provenance: 'summary' } as const;

export function createCardQueue(deps: CardQueueDeps): CardQueue {
  const { store, memory } = deps;
  const warn = deps.warn ?? (() => {});

  const setState = (callId: string, state: string): Promise<unknown> =>
    store.run('update card_updates set state = ? where call_id = ?', [state, callId]);

  /** True when the call, and so the person, was erased or is being erased now. */
  const erased = async (job: JobRow): Promise<boolean> => {
    if ((await store.get('select 1 as found from calls where id = ?', [job.call_id])) === undefined) return true;
    const pending = await store.get<{ value: string }>('select value from meta where key = ?', [ERASE_PENDING_KEY]);
    return pending?.value.includes(job.contact_id) ?? false; // A contact id is a hash: part of no other text.
  };

  const contactOf = (job: Pick<JobRow, 'contact_id' | 'caller_assurance'>): ContactRef => ({
    contactId: job.contact_id,
    assurance: job.caller_assurance,
  });

  /**
   * The stored card. A memory system that is down may answer with nothing instead of failing, and an
   * empty card written then would replace the real one: right after a call its own note must be there.
   */
  const cardOf = async (contact: ContactRef, justCalled: boolean): Promise<CallerCard> => {
    const stored = await memory.get(CARD_KEY, { contact });
    if (stored === undefined && justCalled && (await memory.get(LAST_CALL_KEY, { contact })) === undefined) {
      throw new Error('the memory does not answer');
    }
    return readCard(stored) ?? EMPTY_CARD;
  };

  const write = async (
    job: JobRow,
    change: (card: CallerCard) => CallerCard,
    justCalled: boolean,
  ): Promise<Outcome> => {
    const contact = contactOf(job);
    if (await erased(job)) return 'gone';
    await memory.put(CARD_KEY, change(await cardOf(contact, justCalled)), { contact, ...PRIVATE });
    if (!(await erased(job))) return 'done';
    // The erase ran between the check and the write.
    await memory.forget?.(job.contact_id);
    return 'gone';
  };

  const update = async (callId: string, justCalled: boolean): Promise<Outcome> => {
    const job = await store.get<JobRow>(
      `select u.call_id, u.state, u.attempts, c.contact_id, c.caller_assurance, c.ended_at
         from card_updates u join calls c on c.id = u.call_id
        where u.call_id = ? and u.state = 'waiting' and ${VOUCHED}`,
      [callId],
    );
    if (job === undefined) return 'gone';
    // Counted before the model is asked, so an update that takes the process down is not tried for ever.
    await store.run('update card_updates set attempts = attempts + 1 where call_id = ?', [callId]);
    try {
      const turns = await store.all<StoredTurn>(
        'select idx, role, text from call_turns where call_id = ? order by idx',
        [callId],
      );
      if (!turns.some((turn) => turn.role === 'party')) {
        await setState(callId, 'expired');
        return 'gone';
      }
      const changes = await updateCard(
        await deps.llm(),
        { card: await cardOf(contactOf(job), justCalled), turns, endedAt: job.ended_at },
        deps.signal === undefined ? {} : { signal: deps.signal },
      );
      const source = { id: callId, endedAt: job.ended_at };
      // Applied to the card as it is now: the operator's command may have written it meanwhile.
      const outcome = await write(job, (card) => applyChanges(card, changes, source), justCalled);
      if (outcome === 'done') await setState(callId, 'done');
      return outcome;
    } catch (error) {
      // A process that ends has not failed at it; the count still stops a third try.
      if (deps.signal?.aborted !== true) {
        warn(error, 'the card of a caller could not be updated; the card stays as it was');
      }
      if (job.attempts + 1 >= ATTEMPTS_MAX) await setState(callId, 'failed');
      return 'failed';
    }
  };

  const guarded = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await inTurn(deps.receptionistId, work);
    } catch (error) {
      if (deps.signal?.aborted !== true) warn(error, 'the cards of callers could not be updated');
    }
  };

  const waiting = async (): Promise<string[]> => {
    const rows = await store.all<{ call_id: string }>(
      `select u.call_id from card_updates u join calls c on c.id = u.call_id
        where u.state = 'waiting' order by c.ended_at, c.id`,
    );
    return rows.map((row) => row.call_id);
  };

  const missing = async (): Promise<string[]> => {
    const rows = await store.all<{
      id: string;
      contact_id: string;
      caller_assurance: ContactRef['assurance'];
      state: string | null;
    }>(
      `select c.id, c.contact_id, c.caller_assurance, u.state from calls c left join card_updates u on u.call_id = c.id
        where ${VOUCHED} and ${HAS_TURNS} order by c.ended_at, c.id`,
    );
    // A contact without a card (another memory adapter was chosen) needs all of their calls again.
    const hasCard = new Map<string, boolean>();
    for (const row of rows) {
      if (hasCard.has(row.contact_id)) continue;
      const stored = await memory.get(CARD_KEY, { contact: contactOf(row) });
      hasCard.set(row.contact_id, readCard(stored) !== undefined);
    }
    return rows.filter((row) => row.state !== 'done' || hasCard.get(row.contact_id) === false).map((row) => row.id);
  };

  return {
    run: (callId) => guarded(() => update(callId, true)),
    resume: () =>
      guarded(async () => {
        for (const callId of await waiting()) {
          if (deps.signal?.aborted === true) return;
          await update(callId, false);
        }
      }),
    missing,
    build: () =>
      inTurn(deps.receptionistId, async () => {
        const result = { done: 0, failed: 0 };
        for (const callId of await missing()) {
          if (deps.signal?.aborted === true) break;
          await store.run(
            `insert into card_updates (call_id, state) values (?, 'waiting')
               on conflict (call_id) do update set state = 'waiting', attempts = 0`,
            [callId],
          );
          const outcome = await update(callId, false);
          if (outcome !== 'gone') result[outcome]++;
        }
        return result;
      }),
    expire: () =>
      inTurn(deps.receptionistId, async () => {
        const rows = await store.all<JobRow>(
          `select u.call_id, u.state, u.attempts, c.contact_id, c.caller_assurance, c.ended_at
             from card_updates u join calls c on c.id = u.call_id
            where u.state = 'done' and not exists (select 1 from call_turns t where t.call_id = c.id)`,
        );
        const byContact = new Map<string, JobRow[]>();
        for (const row of rows) byContact.set(row.contact_id, [...(byContact.get(row.contact_id) ?? []), row]);
        let cards = 0;
        for (const jobs of byContact.values()) {
          const [job] = jobs as [JobRow];
          const gone = new Set(jobs.map((row) => row.call_id));
          const stored = readCard(await memory.get(CARD_KEY, { contact: contactOf(job) }));
          if (stored === undefined) continue; // Nothing to take off, or a memory that does not answer: again next time.
          if (withoutCalls(stored, gone) !== undefined) {
            await write(job, (card) => withoutCalls(card, gone) ?? card, false);
            cards++;
          }
          for (const id of gone) await setState(id, 'expired');
        }
        return cards;
      }),
  };
}
