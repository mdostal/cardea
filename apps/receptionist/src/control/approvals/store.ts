// SQLite persistence for pending approvals in the registry database (`instance.db`).
// Every pending approval has a 128-bit random base64url id, a SHA-256 input_hash over canonical
// JSON, an expiry (a day unless the install setting `approvals.wait_minutes` says otherwise, PANT-3542), and
// redacted input_json (secrets never enter this table). A protected value given with a request waits in
// `approval_secrets` until the approval is decided or expires. An expired request keeps its change for 30 days
// under "Ran out", so a person can ask again; then it is wiped like a decided one.
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import type { HomePath } from '../../home/resolve.js';
import {
  APPROVAL_APPLIED,
  APPROVAL_REFUSED,
  APPROVAL_REJECTED,
  APPROVAL_REQUESTED,
  type ApprovalRejectedReason,
  type AuditSurface,
  writeSystemAudit,
} from '../../log/audit.js';
import { redactSecrets } from '../../log/redact.js';
import type { OperationVia } from '../../operations/types.js';
import { approvalWaitMinutes } from '../../settings/approval-wait.js';
import { migrate } from '../../store/migrate.js';
import { clearWriteAheadLog, openStore, type Store } from '../../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../store/system-store.js';
import type { ApprovalRequest, ApprovalStatus, ApprovalTarget, PendingApproval } from './port.js';

/** How long a request waits for a person when the install sets nothing: a day (PANT-3542). */
export const APPROVAL_TTL_MS = approvalWaitMinutes(undefined) * 60 * 1000;

/** How long an expired request stays under "Ran out" with its change, so a person can ask again (PANT-3542). */
export const RAN_OUT_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

interface ApprovalRow {
  id: string;
  operation: string;
  receptionist_slug: string | null;
  input_json: string;
  input_hash: string;
  summary: string;
  surface: OperationVia;
  created_at: number;
  expires_at: number;
  status: ApprovalStatus;
  requester: string | null;
  target_json: string | null;
  ran_out_until: number | null;
  asked_again_as: string | null;
}

function parseTarget(raw: string | null): ApprovalTarget | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ApprovalTarget>;
    if (typeof parsed.name !== 'string') return null;
    return { name: parsed.name, value: typeof parsed.value === 'string' ? parsed.value : null };
  } catch {
    return null;
  }
}

function toPendingApproval(row: ApprovalRow): PendingApproval {
  return {
    id: row.id,
    operation: row.operation,
    receptionistSlug: row.receptionist_slug,
    inputJson: row.input_json,
    inputHash: row.input_hash,
    summary: row.summary,
    surface: row.surface,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    status: row.status,
    requester: row.requester,
    target: parseTarget(row.target_json),
    ranOutUntil: row.ran_out_until,
    askedAgainAs: row.asked_again_as,
  };
}

/** Deterministic canonical JSON for hashing identical inputs regardless of key order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const entries = keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

export function hashInput(input: unknown): { inputJson: string; inputHash: string } {
  const safe = redactSecrets(input);
  const inputJson = canonicalJson(safe);
  const inputHash = createHash('sha256').update(inputJson, 'utf8').digest('hex');
  return { inputJson, inputHash };
}

/**
 * A 128-bit random id. It is typed as `cardea approve <id>`, where a leading `-` would be read as an
 * option, so an id that starts with one is drawn again.
 */
export function newApprovalId(draw: () => Buffer = () => randomBytes(16)): string {
  let id = draw().toString('base64url');
  while (id.startsWith('-')) id = draw().toString('base64url');
  return id;
}

export interface ApprovalStore {
  request(req: ApprovalRequest): Promise<PendingApproval>;
  listPending(): Promise<PendingApproval[]>;
  /** Expired requests still kept, newest first, that nobody asked again (PANT-3542). */
  listRanOut(): Promise<PendingApproval[]>;
  /** Links the expired request `id` to the request `newId` a person made from it, and wipes its change. */
  markAskedAgain(id: string, newId: string): Promise<void>;
  get(id: string): Promise<PendingApproval | undefined>;
  markApplied(id: string, approver: string): Promise<PendingApproval>;
  markRefused(id: string, approver?: string): Promise<PendingApproval>;
  markExpired(id: string, approver?: string): Promise<PendingApproval>;
  /**
   * Records a rejected attempt to apply `id` (D93) as `approval_rejected` with its reason. With
   * `close`, the approval is also decided as refused and can never apply; without it (a wrong code,
   * a replay) it stays as it is.
   */
  markRejected(
    id: string,
    reason: ApprovalRejectedReason,
    approver: string,
    opts?: { close?: boolean },
  ): Promise<PendingApproval>;
  /** The protected values held with a pending approval; empty once it is decided or expired. */
  held(id: string): Promise<Map<string, Secret>>;
}

/** Sanitizes an OS username to fit the typed audit column grammar. */
export function sanitizeApprover(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  return cleaned === '' ? 'unknown' : cleaned;
}

/** Told of every approval that becomes pending in this process; never of one asked for again. */
export type ApprovalPendingHook = (approval: PendingApproval) => void;

let pendingHook: ApprovalPendingHook | undefined;

/**
 * Sets (or with undefined clears) what is told when an approval becomes pending (s12-push): the
 * running service pushes it to the browsers that subscribed. A hook that throws changes nothing.
 */
export function setApprovalPendingHook(hook: ApprovalPendingHook | undefined): void {
  pendingHook = hook;
}

export function createApprovalStore(store: Store, now: () => number = () => Date.now()): ApprovalStore {
  /** True when a held value went with an expired approval: the caller then clears the write-ahead log. */
  async function expireStale(tx: Store, current: number): Promise<boolean> {
    // An expired request keeps its change for 30 days so a person can ask again (PANT-3542); its held values go now.
    await tx.run(
      `update approvals set status = 'expired', ran_out_until = expires_at + ?
       where status = 'pending' and expires_at <= ?`,
      [RAN_OUT_KEPT_MS, current],
    );
    // After that it is wiped like a decided one.
    await tx.run(
      `update approvals set input_json = '{}', summary = 'expired', ran_out_until = null
       where status = 'expired' and ran_out_until is not null and ran_out_until <= ?`,
      [current],
    );
    const held = await tx.get<{ n: number }>(
      `select count(*) as n from approval_secrets
       where approval_id in (select id from approvals where status != 'pending')`,
    );
    if (Number(held?.n ?? 0) === 0) return false;
    await tx.run(
      "delete from approval_secrets where approval_id in (select id from approvals where status != 'pending')",
    );
    return true;
  }

  /** Keeps `held` with the pending approval `id`, in place of what it held before. */
  async function hold(tx: Store, id: string, held: ReadonlyMap<string, Secret> | undefined): Promise<void> {
    if (held === undefined || held.size === 0) return;
    await tx.run('delete from approval_secrets where approval_id = ?', [id]);
    for (const [field, value] of held) {
      await tx.run('insert into approval_secrets (approval_id, field, value) values (?, ?, ?)', [
        id,
        field,
        value.reveal(),
      ]);
    }
  }

  /**
   * Nothing reads the input of a decided approval again, and it may name a person (`contacts.forget`
   * holds the number to erase), so it goes with the decision, from the write-ahead log too. The audit
   * keeps what was decided.
   */
  async function decide(tx: Store, id: string, status: Exclude<ApprovalStatus, 'pending'>): Promise<void> {
    await tx.run("update approvals set status = ?, input_json = '{}', summary = ? where id = ?", [status, status, id]);
    await tx.run('delete from approval_secrets where approval_id = ?', [id]);
  }

  return {
    async request(req: ApprovalRequest): Promise<PendingApproval> {
      const current = now();
      const { inputJson, inputHash } = hashInput(req.input);
      let expired = false;
      let created = false;
      const pending = await store.transaction(async (tx) => {
        expired = await expireStale(tx, current);
        const existing = await tx.get<ApprovalRow>(
          "select * from approvals where operation = ? and input_hash = ? and status = 'pending'",
          [req.operation, inputHash],
        );
        if (existing !== undefined) {
          // The same request again: what it holds now is what a person would approve.
          await hold(tx, existing.id, req.held);
          return toPendingApproval(existing);
        }
        const id = newApprovalId();
        // Read when the request is made: a later change of the setting never moves the end of this one.
        const wait = await tx.get<{ value: string }>(
          "select value from install_settings where key = 'approvals.wait_minutes'",
        );
        const expiresAt = current + approvalWaitMinutes(wait?.value) * 60 * 1000;
        const slug = req.receptionistSlug ?? null;
        const requester = req.requester ?? null;
        const targetJson = req.target === undefined ? null : JSON.stringify(req.target);
        await tx.run(
          `insert into approvals
             (id, operation, receptionist_slug, input_json, input_hash, summary, surface, created_at, expires_at, status,
              requester, target_json)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [
            id,
            req.operation,
            slug,
            inputJson,
            inputHash,
            req.summary,
            req.surface,
            current,
            expiresAt,
            requester,
            targetJson,
          ],
        );
        await hold(tx, id, req.held);
        created = true;
        await writeSystemAudit(tx, {
          kind: APPROVAL_REQUESTED,
          operation: req.operation,
          approvalId: id,
          requestingSurface: req.surface as AuditSurface,
          at: new Date(current).toISOString(),
        });
        return {
          id,
          operation: req.operation,
          receptionistSlug: slug,
          inputJson,
          inputHash,
          summary: req.summary,
          surface: req.surface,
          createdAt: current,
          expiresAt,
          status: 'pending',
          requester,
          target: req.target ?? null,
          ranOutUntil: null,
          askedAgainAs: null,
        } satisfies PendingApproval;
      });
      if (expired) await clearWriteAheadLog(store);
      if (created) {
        try {
          pendingHook?.(pending);
        } catch {
          // A push that cannot start never fails the request.
        }
      }
      return pending;
    },

    async listPending(): Promise<PendingApproval[]> {
      const current = now();
      let expired = false;
      const rows = await store.transaction(async (tx) => {
        expired = await expireStale(tx, current);
        return tx.all<ApprovalRow>("select * from approvals where status = 'pending' order by created_at asc");
      });
      if (expired) await clearWriteAheadLog(store);
      return rows.map(toPendingApproval);
    },

    async listRanOut(): Promise<PendingApproval[]> {
      const current = now();
      let expired = false;
      const rows = await store.transaction(async (tx) => {
        expired = await expireStale(tx, current);
        return tx.all<ApprovalRow>(
          `select * from approvals
           where status = 'expired' and ran_out_until > ? and asked_again_as is null
           order by expires_at desc`,
          [current],
        );
      });
      if (expired) await clearWriteAheadLog(store);
      return rows.map(toPendingApproval);
    },

    async markAskedAgain(id: string, newId: string): Promise<void> {
      // The new request holds the change now; the old one never applies, so it keeps nothing.
      await store.run(
        `update approvals set asked_again_as = ?, input_json = '{}', summary = 'expired', ran_out_until = null
         where id = ? and status = 'expired'`,
        [newId, id],
      );
      await clearWriteAheadLog(store);
    },

    async held(id: string): Promise<Map<string, Secret>> {
      const rows = await store.all<{ field: string; value: string }>(
        `select s.field, s.value from approval_secrets s join approvals a on a.id = s.approval_id
         where s.approval_id = ? and a.status = 'pending' order by s.field`,
        [id],
      );
      return new Map(rows.map((row) => [row.field, Secret.of(row.value)]));
    },

    async get(id: string): Promise<PendingApproval | undefined> {
      const row = await store.get<ApprovalRow>('select * from approvals where id = ?', [id]);
      return row === undefined ? undefined : toPendingApproval(row);
    },

    async markApplied(id: string, approver: string): Promise<PendingApproval> {
      const current = now();
      const safeApprover = sanitizeApprover(approver);
      const decided = await store.transaction(async (tx) => {
        const row = await tx.get<ApprovalRow>('select * from approvals where id = ?', [id]);
        if (row === undefined) throw new Error(`Approval ${id} not found`);
        await decide(tx, id, 'applied');
        await writeSystemAudit(tx, {
          kind: APPROVAL_APPLIED,
          operation: row.operation,
          approvalId: id,
          requestingSurface: row.surface as AuditSurface,
          approver: safeApprover,
          at: new Date(current).toISOString(),
        });
        return toPendingApproval({ ...row, status: 'applied' });
      });
      await clearWriteAheadLog(store);
      return decided;
    },

    async markRefused(id: string, approver?: string): Promise<PendingApproval> {
      const current = now();
      const safeApprover = approver !== undefined ? sanitizeApprover(approver) : undefined;
      const decided = await store.transaction(async (tx) => {
        const row = await tx.get<ApprovalRow>('select * from approvals where id = ?', [id]);
        if (row === undefined) throw new Error(`Approval ${id} not found`);
        await decide(tx, id, 'refused');
        await writeSystemAudit(tx, {
          kind: APPROVAL_REFUSED,
          operation: row.operation,
          approvalId: id,
          requestingSurface: row.surface as AuditSurface,
          ...(safeApprover !== undefined ? { approver: safeApprover } : {}),
          at: new Date(current).toISOString(),
        });
        return toPendingApproval({ ...row, status: 'refused' });
      });
      await clearWriteAheadLog(store);
      return decided;
    },

    async markRejected(id, reason, approver, opts = {}): Promise<PendingApproval> {
      const current = now();
      const safeApprover = sanitizeApprover(approver);
      const close = opts.close === true;
      const decided = await store.transaction(async (tx) => {
        const row = await tx.get<ApprovalRow>('select * from approvals where id = ?', [id]);
        if (row === undefined) throw new Error(`Approval ${id} not found`);
        if (close && row.status === 'pending') await decide(tx, id, 'refused');
        await writeSystemAudit(tx, {
          kind: APPROVAL_REJECTED,
          operation: row.operation,
          approvalId: id,
          reason,
          approver: safeApprover,
          at: new Date(current).toISOString(),
        });
        return toPendingApproval(close && row.status === 'pending' ? { ...row, status: 'refused' } : row);
      });
      if (close) await clearWriteAheadLog(store);
      return decided;
    },

    async markExpired(id: string, approver?: string): Promise<PendingApproval> {
      const current = now();
      const safeApprover = approver !== undefined ? sanitizeApprover(approver) : undefined;
      const decided = await store.transaction(async (tx) => {
        const row = await tx.get<ApprovalRow>('select * from approvals where id = ?', [id]);
        if (row === undefined) throw new Error(`Approval ${id} not found`);
        // Like expireStale: the change stays for "Ran out" (PANT-3542); the held values go.
        const ranOutUntil = row.status === 'pending' ? row.expires_at + RAN_OUT_KEPT_MS : row.ran_out_until;
        await tx.run("update approvals set status = 'expired', ran_out_until = ? where id = ?", [ranOutUntil, id]);
        await tx.run('delete from approval_secrets where approval_id = ?', [id]);
        await writeSystemAudit(tx, {
          kind: APPROVAL_REFUSED,
          operation: row.operation,
          approvalId: id,
          requestingSurface: row.surface as AuditSurface,
          ...(safeApprover !== undefined ? { approver: safeApprover } : {}),
          at: new Date(current).toISOString(),
        });
        return toPendingApproval({ ...row, status: 'expired', ran_out_until: ranOutUntil });
      });
      await clearWriteAheadLog(store);
      return decided;
    },
  };
}

/** Opens the registry database for `home`, ensures migrations are applied, runs `fn`, and closes it. */
export async function withApprovalsStore<T>(
  home: HomePath,
  fn: (approvalStore: ApprovalStore) => Promise<T>,
  now?: () => number,
): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), {
    applicationId: REGISTRY_APPLICATION_ID,
  });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(createApprovalStore(store, now));
  } finally {
    await store.close();
  }
}
