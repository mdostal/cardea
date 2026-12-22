// The contacts outbox table in `install/memory.db` (PANT-2881, D81, D41). Every proposal to a contact
// book is a row here first; a row reaches the sink only when the operator sends it, or when
// `contacts_sink.auto_send` is on for the receptionist that made it. The rows are plain storage:
// nothing here talks to a sink, a model or a surface.
//
// States: `waiting` (held for the operator), `sent` (the sink has the record), `dropped` (the operator
// said no), `failed` (a send did not complete; it stays retryable and keeps the reason as a short code).
import { randomUUID } from 'node:crypto';
import { type ContactProposal, contactProposalSchema, idempotencyKey } from '../contracts/contacts-sink.js';
import type { Store } from '../store/sqlite.js';

export const OUTBOX_STATES = ['waiting', 'sent', 'dropped', 'failed'] as const;
export type OutboxState = (typeof OUTBOX_STATES)[number];

/** A receptionist holds at most this many rows that wait or failed; more are refused so a flood cannot grow the file. */
export const OUTBOX_OPEN_LIMIT = 500;

export interface OutboxRow {
  id: string;
  receptionist_id: string;
  state: OutboxState;
  idempotency_key: string;
  source_kind: string;
  source_ref: string;
  contact_id: string;
  proposal: ContactProposal;
  attempts: number;
  last_error: string | null;
  sink_adapter: string | null;
  sink_record: string | null;
  sink_status: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  dropped_at: string | null;
}

type RawRow = Omit<OutboxRow, 'proposal'> & { proposal_json: string };

function present(raw: RawRow): OutboxRow {
  const { proposal_json, ...rest } = raw;
  // A stored row is read back through the contract again: a damaged one throws and is never sent.
  return { ...rest, proposal: contactProposalSchema.parse(JSON.parse(proposal_json)) };
}

/**
 * True when a stored proposal says what `next` says, whatever time each was made and whether the service
 * ran to give it a link: neither is a detail of the person.
 */
function sameDetails(storedJson: string, next: ContactProposal): boolean {
  const details = (p: ContactProposal) => {
    const { link: _link, ...source } = p.source;
    return JSON.stringify({ ...p, source: { ...source, at: '' } });
  };
  try {
    return details(contactProposalSchema.parse(JSON.parse(storedJson))) === details(next);
  } catch {
    return false;
  }
}

export const outboxId = (): string => `co_${randomUUID()}`;
export const OUTBOX_ID = /^co_[0-9a-f-]{36}$/;

export type EnqueueResult =
  | { status: 'queued'; id: string }
  | { status: 'updated'; id: string; state: OutboxState }
  | { status: 'unchanged'; id: string; state: OutboxState }
  | { status: 'full' };

/**
 * Puts one proposal in the outbox as `waiting`. The same conversation and person offered again is the
 * same row: by default it is left exactly as it is (a call that is finished twice, a dropped proposal
 * that must stay dropped). `revise` is for a person offering the contact again by hand: a proposal that
 * differs replaces the held details and returns the row to `waiting`.
 */
export async function enqueue(
  db: Store,
  input: { receptionistId: string; proposal: ContactProposal; at: string; revise?: boolean },
): Promise<EnqueueResult> {
  const proposal = contactProposalSchema.parse(input.proposal);
  const key = idempotencyKey(proposal.source, proposal.cardeaContactId);
  const json = JSON.stringify(proposal);
  return db.transaction(async (tx) => {
    const found = await tx.get<RawRow>(
      'select * from contacts_outbox where receptionist_id = ? and idempotency_key = ?',
      [input.receptionistId, key],
    );
    if (found !== undefined) {
      const same = sameDetails(found.proposal_json, proposal);
      if (input.revise !== true || (same && found.state !== 'dropped')) {
        return { status: 'unchanged', id: found.id, state: found.state };
      }
      await tx.run(
        `update contacts_outbox set proposal_json = ?, state = 'waiting', last_error = null,
           dropped_at = null, sent_at = null, updated_at = ? where id = ?`,
        [json, input.at, found.id],
      );
      return { status: 'updated', id: found.id, state: 'waiting' };
    }
    const open = await tx.get<{ n: number }>(
      "select count(*) as n from contacts_outbox where receptionist_id = ? and state in ('waiting', 'failed')",
      [input.receptionistId],
    );
    if ((open?.n ?? 0) >= OUTBOX_OPEN_LIMIT) return { status: 'full' };
    const id = outboxId();
    await tx.run(
      `insert into contacts_outbox (id, receptionist_id, state, idempotency_key, source_kind, source_ref,
         contact_id, proposal_json, created_at, updated_at) values (?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.receptionistId,
        key,
        proposal.source.kind,
        proposal.source.ref,
        proposal.cardeaContactId,
        json,
        input.at,
        input.at,
      ],
    );
    return { status: 'queued', id };
  });
}

export async function getRow(db: Store, receptionistId: string, id: string): Promise<OutboxRow | undefined> {
  const raw = await db.get<RawRow>('select * from contacts_outbox where receptionist_id = ? and id = ?', [
    receptionistId,
    id,
  ]);
  return raw === undefined ? undefined : present(raw);
}

export async function listRows(
  db: Store,
  receptionistId: string,
  opts: { state?: OutboxState | undefined; limit?: number | undefined } = {},
): Promise<OutboxRow[]> {
  const raws = await db.all<RawRow>(
    `select * from contacts_outbox where receptionist_id = ? and (? is null or state = ?)
     order by created_at desc, id desc limit ?`,
    [receptionistId, opts.state ?? null, opts.state ?? null, opts.limit ?? 50],
  );
  const rows: OutboxRow[] = [];
  for (const raw of raws) {
    try {
      rows.push(present(raw));
    } catch {
      // A damaged row is left out of the list and never sent; `send` names it by id.
    }
  }
  return rows;
}

/** The ids of the rows that can still be sent, oldest first: `waiting` and `failed`. */
export async function sendableIds(db: Store, receptionistId: string): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    "select id from contacts_outbox where receptionist_id = ? and state in ('waiting', 'failed') order by created_at, id",
    [receptionistId],
  );
  return rows.map((row) => row.id);
}

export async function countByState(db: Store, receptionistId: string): Promise<Record<OutboxState, number>> {
  const counts: Record<OutboxState, number> = { waiting: 0, sent: 0, dropped: 0, failed: 0 };
  const rows = await db.all<{ state: OutboxState; n: number }>(
    'select state, count(*) as n from contacts_outbox where receptionist_id = ? group by state',
    [receptionistId],
  );
  for (const row of rows) counts[row.state] = row.n;
  return counts;
}

export async function markSent(
  db: Store,
  id: string,
  sink: { adapter: string; record: string | null; status: string },
  at: string,
): Promise<void> {
  await db.run(
    `update contacts_outbox set state = 'sent', attempts = attempts + 1, last_error = null, sink_adapter = ?,
       sink_record = ?, sink_status = ?, sent_at = ?, updated_at = ? where id = ?`,
    [sink.adapter, sink.record, sink.status, at, at, id],
  );
}

export async function markFailed(db: Store, id: string, error: string, at: string): Promise<void> {
  await db.run(
    "update contacts_outbox set state = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ? where id = ?",
    [error.slice(0, 300), at, id],
  );
}

/** Drops one row that has not been sent. Returns false when it was already sent, already dropped or missing. */
export async function markDropped(db: Store, receptionistId: string, id: string, at: string): Promise<boolean> {
  const done = await db.run(
    `update contacts_outbox set state = 'dropped', dropped_at = ?, updated_at = ?
       where receptionist_id = ? and id = ? and state in ('waiting', 'failed')`,
    [at, at, receptionistId, id],
  );
  return done.changes > 0;
}

/** The row one idempotency key names, with its state; undefined when nothing was ever held for it. */
export async function findByKey(
  db: Store,
  receptionistId: string,
  key: string,
): Promise<{ id: string; state: OutboxState } | undefined> {
  return db.get<{ id: string; state: OutboxState }>(
    'select id, state from contacts_outbox where receptionist_id = ? and idempotency_key = ?',
    [receptionistId, key],
  );
}

/**
 * Erases every row of one receptionist, whatever its state, when the receptionist is removed
 * (PANT-3070): a proposal holds what the other party said and must not outlive the receptionist that
 * made it. `secure_delete` overwrites the freed pages. Returns the number of rows erased.
 */
export async function deleteForReceptionist(db: Store, receptionistId: string): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.run('pragma secure_delete = on');
    const done = await tx.run('delete from contacts_outbox where receptionist_id = ?', [receptionistId]);
    return done.changes;
  });
}
