// The dispatch tables of one receptionist's file (migration 0036). Plain reads and writes; the rules
// (who may be messaged, what autonomy allows) are in `service.ts`. Nothing here sends or drafts.
import { randomBytes } from 'node:crypto';
import type { Store } from '../store/sqlite.js';
import {
  type DispatchChannel,
  type DispatchList,
  FINAL_STATES,
  type ItemState,
  type OutcomeKind,
  type SkipReason,
} from './types.js';

const newId = (prefix: 'dsp' | 'dit' | 'out') => `${prefix}_${randomBytes(8).toString('hex')}`;

export interface DispatchRow {
  readonly id: string;
  readonly source: string;
  readonly listRef: string;
  readonly channel: DispatchChannel;
  readonly connection: string;
  readonly reason: string;
  readonly subject: string;
  readonly wording: string;
  readonly followUpAfterDays: number | null;
  readonly followUpWording: string | null;
  readonly followUpMax: number;
  readonly context: readonly { key: string; value: string }[];
  readonly submittedVia: string;
  readonly createdAt: string;
  readonly cancelledAt: string | null;
}

interface DispatchDb {
  id: string;
  source: string;
  list_ref: string;
  channel: DispatchChannel;
  connection: string;
  reason: string;
  subject: string;
  wording: string;
  follow_up_after_days: number | null;
  follow_up_wording: string | null;
  follow_up_max: number;
  context_json: string;
  submitted_via: string;
  created_at: string;
  cancelled_at: string | null;
}

function contextOf(json: string): DispatchRow['context'] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as DispatchRow['context']) : [];
  } catch {
    return [];
  }
}

const toDispatch = (r: DispatchDb): DispatchRow => ({
  id: r.id,
  source: r.source,
  listRef: r.list_ref,
  channel: r.channel,
  connection: r.connection,
  reason: r.reason,
  subject: r.subject,
  wording: r.wording,
  followUpAfterDays: r.follow_up_after_days,
  followUpWording: r.follow_up_wording,
  followUpMax: r.follow_up_max,
  context: contextOf(r.context_json),
  submittedVia: r.submitted_via,
  createdAt: r.created_at,
  cancelledAt: r.cancelled_at,
});

export interface ItemRow {
  readonly id: string;
  readonly dispatchId: string;
  readonly position: number;
  readonly ref: string;
  readonly name: string | null;
  readonly address: string;
  readonly note: string | null;
  readonly contactId: string;
  readonly state: ItemState;
  readonly skipReason: SkipReason | null;
  /** Why the check before sending holds this person back for now (s46-gate). */
  readonly waitReason: string | null;
  /** A first message the shared contact check holds back is not looked at again before this (PANT-4920). */
  readonly notBefore: string | null;
  readonly thread: string | null;
  readonly replyId: string | null;
  readonly autonomy: string | null;
  readonly send: 'on_approval' | 'by_hand' | null;
  readonly attempts: number;
  readonly followUpsMade: number;
  readonly draftedAt: string | null;
  readonly sentAt: string | null;
  readonly followUpDueAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface ItemDb {
  id: string;
  dispatch_id: string;
  position: number;
  ref: string;
  name: string | null;
  address: string;
  note: string | null;
  contact_id: string;
  state: ItemState;
  skip_reason: SkipReason | null;
  wait_reason: string | null;
  not_before: string | null;
  thread: string | null;
  reply_id: string | null;
  autonomy: string | null;
  send: 'on_approval' | 'by_hand' | null;
  attempts: number;
  follow_ups_made: number;
  drafted_at: string | null;
  sent_at: string | null;
  follow_up_due_at: string | null;
  created_at: string;
  updated_at: string;
}

const toItem = (r: ItemDb): ItemRow => ({
  id: r.id,
  dispatchId: r.dispatch_id,
  position: r.position,
  ref: r.ref,
  name: r.name,
  address: r.address,
  note: r.note,
  contactId: r.contact_id,
  state: r.state,
  skipReason: r.skip_reason,
  waitReason: r.state === 'queued' || r.state === 'sent' ? r.wait_reason : null,
  notBefore: r.state === 'queued' ? r.not_before : null,
  thread: r.thread,
  replyId: r.reply_id,
  autonomy: r.autonomy,
  send: r.send,
  attempts: r.attempts,
  followUpsMade: r.follow_ups_made,
  draftedAt: r.drafted_at,
  sentAt: r.sent_at,
  followUpDueAt: r.follow_up_due_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** One person of a list, with the address the channel keeps and the contact id derived from it. */
export interface NewPerson {
  ref: string;
  name?: string | undefined;
  address: string;
  note?: string | undefined;
  contactId: string;
}

/**
 * Stores a dispatch and its people, all queued. A list the pipeline already handed over (the same
 * `source` and `list_ref`) is not stored again: the first one is returned with `created: false`.
 */
export async function createDispatch(
  store: Store,
  input: { list: DispatchList; connection: string; people: readonly NewPerson[]; via: string; now: Date },
): Promise<{ created: boolean; dispatch: DispatchRow }> {
  const { list, connection, people, via, now } = input;
  return store.transaction(async (tx) => {
    if (list.list_ref !== undefined) {
      const existing = await tx.get<DispatchDb>('SELECT * FROM dispatches WHERE source=? AND list_ref=?', [
        list.source,
        list.list_ref,
      ]);
      if (existing !== undefined) return { created: false, dispatch: toDispatch(existing) };
    }
    const id = newId('dsp');
    const at = now.toISOString();
    await tx.run(
      `INSERT INTO dispatches(id, source, list_ref, channel, connection, reason, subject, wording,
         follow_up_after_days, follow_up_wording, follow_up_max, context_json, submitted_via, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        list.source,
        list.list_ref ?? '',
        list.channel,
        connection,
        list.reason,
        list.subject ?? '',
        list.wording,
        list.follow_up?.after_days ?? null,
        list.follow_up?.wording ?? null,
        list.follow_up?.max ?? 0,
        JSON.stringify(list.context),
        via,
        at,
      ],
    );
    for (const [position, p] of people.entries()) {
      await tx.run(
        `INSERT INTO dispatch_items(id, dispatch_id, position, ref, name, address, note, contact_id, state, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,'queued',?,?)`,
        [newId('dit'), id, position, p.ref, p.name ?? null, p.address, p.note ?? null, p.contactId, at, at],
      );
    }
    const row = await tx.get<DispatchDb>('SELECT * FROM dispatches WHERE id=?', [id]);
    if (row === undefined) throw new Error('dispatch could not be read after insert');
    return { created: true, dispatch: toDispatch(row) };
  });
}

export async function getDispatch(store: Store, id: string): Promise<DispatchRow | undefined> {
  const row = await store.get<DispatchDb>('SELECT * FROM dispatches WHERE id=?', [id]);
  return row === undefined ? undefined : toDispatch(row);
}

export async function listDispatches(store: Store, limit: number): Promise<DispatchRow[]> {
  const rows = await store.all<DispatchDb>('SELECT * FROM dispatches ORDER BY created_at DESC, rowid DESC LIMIT ?', [
    limit,
  ]);
  return rows.map(toDispatch);
}

export async function listItems(store: Store, dispatchId: string): Promise<ItemRow[]> {
  const rows = await store.all<ItemDb>('SELECT * FROM dispatch_items WHERE dispatch_id=? ORDER BY position', [
    dispatchId,
  ]);
  return rows.map(toItem);
}

export async function getItem(store: Store, id: string): Promise<ItemRow | undefined> {
  const row = await store.get<ItemDb>('SELECT * FROM dispatch_items WHERE id=?', [id]);
  return row === undefined ? undefined : toItem(row);
}

export async function itemByThread(store: Store, connection: string, thread: string): Promise<ItemRow | undefined> {
  const row = await store.get<ItemDb>(
    `SELECT i.* FROM dispatch_items i JOIN dispatches d ON d.id = i.dispatch_id
      WHERE d.connection = ? AND i.thread = ? AND i.state IN ('drafted','sent','replied')
      ORDER BY i.updated_at DESC LIMIT 1`,
    [connection, thread],
  );
  return row === undefined ? undefined : toItem(row);
}

/** The counts of a dispatch's people by state. */
export async function countItems(store: Store, dispatchId: string): Promise<Partial<Record<ItemState, number>>> {
  const rows = await store.all<{ state: ItemState; n: number }>(
    'SELECT state, count(*) AS n FROM dispatch_items WHERE dispatch_id=? GROUP BY state',
    [dispatchId],
  );
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}

export type ItemPatch = Partial<{
  state: ItemState;
  skipReason: SkipReason | null;
  thread: string | null;
  replyId: string | null;
  autonomy: string | null;
  send: 'on_approval' | 'by_hand' | null;
  attempts: number;
  followUpsMade: number;
  draftedAt: string | null;
  sentAt: string | null;
  followUpDueAt: string | null;
}>;

const COLUMN: Record<keyof ItemPatch, string> = {
  state: 'state',
  skipReason: 'skip_reason',
  thread: 'thread',
  replyId: 'reply_id',
  autonomy: 'autonomy',
  send: 'send',
  attempts: 'attempts',
  followUpsMade: 'follow_ups_made',
  draftedAt: 'drafted_at',
  sentAt: 'sent_at',
  followUpDueAt: 'follow_up_due_at',
};

export async function updateItem(store: Store, id: string, patch: ItemPatch, now: Date): Promise<void> {
  const keys = (Object.keys(patch) as (keyof ItemPatch)[]).filter((k) => patch[k] !== undefined);
  const sets = keys.map((k) => `${COLUMN[k]}=?`);
  await store.run(`UPDATE dispatch_items SET ${[...sets, 'updated_at=?'].join(', ')} WHERE id=?`, [
    ...keys.map((k) => patch[k]),
    now.toISOString(),
    id,
  ]);
}

/** True while a dispatch still has a person to work for. */
export async function isOpen(store: Store, dispatch: DispatchRow): Promise<boolean> {
  if (dispatch.cancelledAt !== null) return false;
  const marks = FINAL_STATES.map(() => '?').join(',');
  const row = await store.get<{ n: number }>(
    `SELECT count(*) AS n FROM dispatch_items WHERE dispatch_id=? AND state NOT IN (${marks})`,
    [dispatch.id, ...FINAL_STATES],
  );
  return (row?.n ?? 0) > 0;
}

export interface OutcomeRow {
  readonly seq: number;
  readonly id: string;
  readonly dispatchId: string;
  readonly itemId: string;
  readonly kind: OutcomeKind;
  readonly at: string;
  readonly messageRef: string;
  readonly thread: string | null;
  readonly detail: string | null;
  readonly notes: string | null;
  readonly deliveredAt: string | null;
  readonly deliveryAttempts: number;
  readonly deliveryNextAt: string | null;
  readonly deliveryError: string | null;
}

interface OutcomeDb {
  seq: number;
  id: string;
  dispatch_id: string;
  item_id: string;
  kind: OutcomeKind;
  at: string;
  message_ref: string;
  thread: string | null;
  detail: string | null;
  notes: string | null;
  delivered_at: string | null;
  delivery_attempts: number;
  delivery_next_at: string | null;
  delivery_error: string | null;
}

const toOutcome = (r: OutcomeDb): OutcomeRow => ({
  seq: r.seq,
  id: r.id,
  dispatchId: r.dispatch_id,
  itemId: r.item_id,
  kind: r.kind,
  at: r.at,
  messageRef: r.message_ref,
  thread: r.thread,
  detail: r.detail,
  notes: r.notes,
  deliveredAt: r.delivered_at,
  deliveryAttempts: r.delivery_attempts,
  deliveryNextAt: r.delivery_next_at,
  deliveryError: r.delivery_error,
});

export interface NewOutcome {
  item: ItemRow;
  kind: OutcomeKind;
  at: Date;
  /** What it is about, so one fact is recorded once: `first`, `f1`, or the message answered. */
  messageRef?: string;
  /** The connection of the thread, with `item.thread`. */
  thread?: string | null;
  /** A fixed word (a skip reason) or the like; never outside text. */
  detail?: string | null;
  /** Notes a person or the receptionist wrote: outside text, returned only under `untrusted`. */
  notes?: string | null;
}

/** Records an outcome once. Undefined when that fact (same person, kind and message) is already recorded. */
export async function recordOutcomeRow(store: Store, o: NewOutcome): Promise<OutcomeRow | undefined> {
  const id = newId('out');
  const res = await store.run(
    `INSERT OR IGNORE INTO dispatch_outcomes(id, dispatch_id, item_id, kind, at, message_ref, thread, detail, notes)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      id,
      o.item.dispatchId,
      o.item.id,
      o.kind,
      o.at.toISOString(),
      o.messageRef ?? '',
      o.thread ?? o.item.thread,
      o.detail ?? null,
      o.notes ?? null,
    ],
  );
  if (res.changes === 0) return undefined;
  const row = await store.get<OutcomeDb>('SELECT * FROM dispatch_outcomes WHERE id=?', [id]);
  return row === undefined ? undefined : toOutcome(row);
}

export interface OutcomeQuery {
  /** Outcomes at or after this time. */
  since?: string | undefined;
  /** Outcomes after this cursor (`seq`): what a pipeline reads from, so it misses none. */
  after?: number | undefined;
  dispatchId?: string | undefined;
  kind?: OutcomeKind | undefined;
  limit: number;
}

export async function listOutcomeRows(store: Store, q: OutcomeQuery): Promise<OutcomeRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.since !== undefined) {
    where.push('at >= ?');
    params.push(q.since);
  }
  if (q.after !== undefined) {
    where.push('seq > ?');
    params.push(q.after);
  }
  if (q.dispatchId !== undefined) {
    where.push('dispatch_id = ?');
    params.push(q.dispatchId);
  }
  if (q.kind !== undefined) {
    where.push('kind = ?');
    params.push(q.kind);
  }
  const rows = await store.all<OutcomeDb>(
    `SELECT * FROM dispatch_outcomes ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`} ORDER BY seq LIMIT ?`,
    [...params, q.limit],
  );
  return rows.map(toOutcome);
}

/** The most outcomes one webhook run delivers. */
export const DELIVERY_BATCH = 50;
export const DELIVERY_ATTEMPTS = 8;

/** The outcomes not delivered yet, oldest first, those that gave up left out. A paused one is in the list: it holds the ones after it. */
export async function undeliveredOutcomes(store: Store, limit = DELIVERY_BATCH): Promise<OutcomeRow[]> {
  const rows = await store.all<OutcomeDb>(
    `SELECT * FROM dispatch_outcomes WHERE delivered_at IS NULL AND delivery_attempts < ? ORDER BY seq LIMIT ?`,
    [DELIVERY_ATTEMPTS, limit],
  );
  return rows.map(toOutcome);
}

export async function markDelivered(store: Store, id: string, now: Date): Promise<void> {
  await store.run('UPDATE dispatch_outcomes SET delivered_at=?, delivery_error=NULL WHERE id=?', [
    now.toISOString(),
    id,
  ]);
}

/** A delivery that failed: tried again after a growing pause, at most `DELIVERY_ATTEMPTS` times. */
export async function markDeliveryFailed(store: Store, row: OutcomeRow, error: string, now: Date): Promise<void> {
  const attempts = row.deliveryAttempts + 1;
  const pauseMinutes = Math.min(2 ** attempts, 60);
  await store.run('UPDATE dispatch_outcomes SET delivery_attempts=?, delivery_next_at=?, delivery_error=? WHERE id=?', [
    attempts,
    new Date(now.getTime() + pauseMinutes * 60_000).toISOString(),
    error,
    row.id,
  ]);
}

export interface WebhookRow {
  readonly url: string;
  readonly secret: string;
  readonly secretShownAt: string | null;
  readonly createdAt: string;
  readonly changedBy: string;
}

interface WebhookDb {
  url: string;
  secret: string;
  secret_shown_at: string | null;
  created_at: string;
  changed_by: string;
}

export async function getWebhook(store: Store): Promise<WebhookRow | undefined> {
  const row = await store.get<WebhookDb>('SELECT * FROM dispatch_webhook WHERE singleton=1');
  return row === undefined
    ? undefined
    : {
        url: row.url,
        secret: row.secret,
        secretShownAt: row.secret_shown_at,
        createdAt: row.created_at,
        changedBy: row.changed_by,
      };
}

/** Sets the webhook with a new secret, which has not been shown yet. */
export async function setWebhook(store: Store, url: string, by: string, now: Date): Promise<void> {
  await store.run(
    `INSERT INTO dispatch_webhook(singleton, url, secret, secret_shown_at, created_at, changed_by)
     VALUES (1,?,?,NULL,?,?)
     ON CONFLICT(singleton) DO UPDATE SET url=excluded.url, secret=excluded.secret, secret_shown_at=NULL,
       created_at=excluded.created_at, changed_by=excluded.changed_by`,
    [url, randomBytes(32).toString('hex'), now.toISOString(), by],
  );
}

export async function clearWebhook(store: Store): Promise<boolean> {
  return (await store.run('DELETE FROM dispatch_webhook WHERE singleton=1')).changes > 0;
}

/** The secret, once: it is marked shown, and a second call finds it taken. */
export async function takeWebhookSecret(store: Store, now: Date): Promise<string | undefined> {
  return store.transaction(async (tx) => {
    const row = await tx.get<WebhookDb>('SELECT * FROM dispatch_webhook WHERE singleton=1');
    if (row === undefined || row.secret_shown_at !== null) return undefined;
    await tx.run('UPDATE dispatch_webhook SET secret_shown_at=? WHERE singleton=1', [now.toISOString()]);
    return row.secret;
  });
}
