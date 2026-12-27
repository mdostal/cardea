// What Cardea keeps of its calls to the operator (PANT-3665, D141), in the install's registry and nowhere else: no
// receptionist's file holds a row of them, so nothing that reads finished calls can find one. The code is not here;
// it is in the secret store (number.ts).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withRegistry } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';

const DAY = 86_400_000;
/** What was said is kept this long; that there was a call stays. */
export const WORDS_KEPT_MS = 90 * DAY;
/** An update an agent leaves; the page and the call show it as data. */
const line = z.string().trim().min(1).max(240);
const list = z.array(line).max(6).default([]);
export const operatorUpdateSchema = z.strictObject({
  headline: line,
  done: list,
  stuck: list,
  next: list,
  /** More, for the questions the operator asks. */
  detail: z.string().trim().max(8000).default(''),
});
export type OperatorUpdate = z.output<typeof operatorUpdateSchema>;

export const CALL_STATES = [
  'ringing',
  'code',
  'talking',
  'done',
  'not_answered',
  'no_code',
  'wrong_code',
  'failed',
  'lost',
] as const;
export type CallState = (typeof CALL_STATES)[number];
export type CallPurpose = 'confirm' | 'status';
export type AskedBy = 'person' | 'agent';

export interface SaidLine {
  who: 'operator' | 'assistant';
  text: string;
}
/** Something for the agents: a question the update did not answer, or a remark to pass on. Never a decision. */
export interface FollowUp {
  kind: 'question' | 'note';
  text: string;
}

export interface OperatorPhone {
  number: string | null;
  confirmed_at: number | null;
  pending: string | null;
  role: string | null;
  agents: boolean;
  bad_calls: number;
  locked: boolean;
}

export interface OperatorCall {
  id: string;
  purpose: CallPurpose;
  asked_by: AskedBy;
  state: CallState;
  placed_at: number;
  answered_at: number | null;
  ended_at: number | null;
  machine: boolean;
  lines: SaidLine[];
  follow_ups: FollowUp[];
}

type PhoneRow = Omit<OperatorPhone, 'agents' | 'locked'> & { agents: number; locked: number };
type CallRow = Omit<OperatorCall, 'machine' | 'lines' | 'follow_ups'> & {
  machine: number;
  lines: string;
  follow_ups: string;
};

const NONE: OperatorPhone = {
  number: null,
  confirmed_at: null,
  pending: null,
  role: null,
  agents: true,
  bad_calls: 0,
  locked: false,
};

async function phoneIn(store: Store): Promise<OperatorPhone> {
  const row = await store.get<PhoneRow>('select * from operator_phone where one = 1');
  if (row === undefined) return NONE;
  const { number, confirmed_at, pending, role, bad_calls } = row;
  return { number, confirmed_at, pending, role, bad_calls, agents: row.agents === 1, locked: row.locked === 1 };
}

export const readOperatorPhone = (home: HomePath): Promise<OperatorPhone> => withRegistry(home, phoneIn);

export function changeOperatorPhone(home: HomePath, change: Partial<OperatorPhone>): Promise<void> {
  return withRegistry(home, (db) =>
    db.transaction(async (tx) => {
      const next = { ...(await phoneIn(tx)), ...change };
      await tx.run(
        `insert or replace into operator_phone (one, number, confirmed_at, pending, role, agents, bad_calls, locked)
         values (1, ?, ?, ?, ?, ?, ?, ?)`,
        [
          next.number,
          next.confirmed_at,
          next.pending,
          next.role,
          Number(next.agents),
          next.bad_calls,
          Number(next.locked),
        ],
      );
    }),
  );
}

export interface StoredUpdate {
  update: OperatorUpdate;
  set_at: number;
  set_by: string;
}

export function readUpdate(home: HomePath): Promise<StoredUpdate | undefined> {
  return withRegistry(home, async (store) => {
    const row = await store.get<{ body: string; set_at: number; set_by: string }>(
      'select body, set_at, set_by from operator_update where one = 1',
    );
    if (row === undefined) return undefined;
    return { update: operatorUpdateSchema.parse(JSON.parse(row.body)), set_at: row.set_at, set_by: row.set_by };
  });
}

export function writeUpdate(home: HomePath, update: OperatorUpdate, by: string, now: number): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run('insert or replace into operator_update (one, body, set_at, set_by) values (1, ?, ?, ?)', [
      JSON.stringify(update),
      now,
      by,
    ]);
  });
}

const callOf = (row: CallRow): OperatorCall => ({
  ...row,
  machine: row.machine === 1,
  lines: JSON.parse(row.lines) as SaidLine[],
  follow_ups: JSON.parse(row.follow_ups) as FollowUp[],
});

/** The newest calls first. */
export function readOperatorCalls(home: HomePath, limit = 5): Promise<OperatorCall[]> {
  return withRegistry(home, async (store) =>
    (await store.all<CallRow>('select * from operator_calls order by placed_at desc, rowid desc limit ?', [limit])).map(
      callOf,
    ),
  );
}

/** How many calls were placed from `start` to `end`: every one, and those agents asked for. */
export async function countCalls(home: HomePath, start: number, end: number): Promise<{ all: number; agents: number }> {
  const row = await withRegistry(home, (store) =>
    store.get<{ n: number; agents: number | null }>(
      `select count(*) n, sum(asked_by = 'agent') agents from operator_calls where placed_at >= ? and placed_at < ?`,
      [start, end],
    ),
  );
  return { all: row?.n ?? 0, agents: row?.agents ?? 0 };
}

/** Writes the call down before anything rings; its id. */
export function placeCall(home: HomePath, purpose: CallPurpose, by: AskedBy, now: number): Promise<string> {
  const id = randomUUID();
  return withRegistry(home, async (store) => {
    await store.run(
      `insert into operator_calls (id, purpose, asked_by, state, placed_at) values (?, ?, ?, 'ringing', ?)`,
      [id, purpose, by, now],
    );
    return id;
  });
}

export type CallChange = Partial<Omit<OperatorCall, 'id' | 'purpose' | 'asked_by' | 'placed_at'>>;

export function changeCall(home: HomePath, id: string, change: CallChange): Promise<void> {
  const entries = Object.entries(change).map(
    ([key, value]) =>
      [key, Array.isArray(value) ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value] as const,
  );
  if (entries.length === 0) return Promise.resolve();
  return withRegistry(home, async (store) => {
    await store.run(`update operator_calls set ${entries.map(([key]) => `${key} = ?`).join(', ')} where id = ?`, [
      ...entries.map(([, value]) => value),
      id,
    ]);
  });
}

/**
 * At start: a call the last run left open is over and is never placed again, and words older than ninety days go.
 */
export function settleOperatorCalls(home: HomePath, now: number): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run(`update operator_calls set state = 'lost', ended_at = ? where ended_at is null`, [now]);
    await store.run(
      `update operator_calls set lines = '[]', follow_ups = '[]' where placed_at < ? and (lines <> '[]' or follow_ups <> '[]')`,
      [now - WORDS_KEPT_MS],
    );
  });
}
