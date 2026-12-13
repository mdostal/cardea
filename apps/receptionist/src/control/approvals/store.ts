// SQLite persistence for pending approvals in the registry database (`instance.db`).
// Every pending approval has a 128-bit random base64url id, a SHA-256 input_hash over canonical
// JSON, a 15-minute expiry, and redacted input_json (secrets never enter this table).
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { HomePath } from '../../home/resolve.js';
import {
  APPROVAL_APPLIED,
  APPROVAL_REFUSED,
  APPROVAL_REQUESTED,
  type AuditSurface,
  writeSystemAudit,
} from '../../log/audit.js';
import { redact } from '../../log/redact.js';
import type { OperationVia } from '../../operations/types.js';
import { migrate } from '../../store/migrate.js';
import { clearWriteAheadLog, openStore, type Store } from '../../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../store/system-store.js';
import type { ApprovalRequest, ApprovalStatus, PendingApproval } from './port.js';

/** Pending approvals expire 15 minutes after creation (constant). */
export const APPROVAL_TTL_MS = 15 * 60 * 1000;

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
  const safe = redact(input);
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
  get(id: string): Promise<PendingApproval | undefined>;
  markApplied(id: string, approver: string): Promise<PendingApproval>;
  markRefused(id: string, approver?: string): Promise<PendingApproval>;
  markExpired(id: string, approver?: string): Promise<PendingApproval>;
}

/** Sanitizes an OS username to fit the typed audit column grammar. */
export function sanitizeApprover(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  return cleaned === '' ? 'unknown' : cleaned;
}

export function createApprovalStore(store: Store, now: () => number = () => Date.now()): ApprovalStore {
  async function expireStale(tx: Store, current: number): Promise<void> {
    await tx.run(
      `update approvals set status = 'expired', input_json = '{}', summary = 'expired'
       where status = 'pending' and expires_at <= ?`,
      [current],
    );
  }

  /**
   * Nothing reads the input of a decided approval again, and it may name a person (`contacts.forget`
   * holds the number to erase), so it goes with the decision, from the write-ahead log too. The audit
   * keeps what was decided.
   */
  async function decide(tx: Store, id: string, status: Exclude<ApprovalStatus, 'pending'>): Promise<void> {
    await tx.run("update approvals set status = ?, input_json = '{}', summary = ? where id = ?", [status, status, id]);
  }

  return {
    async request(req: ApprovalRequest): Promise<PendingApproval> {
      const current = now();
      const { inputJson, inputHash } = hashInput(req.input);
      return store.transaction(async (tx) => {
        await expireStale(tx, current);
        const existing = await tx.get<ApprovalRow>(
          "select * from approvals where operation = ? and input_hash = ? and status = 'pending'",
          [req.operation, inputHash],
        );
        if (existing !== undefined) {
          return toPendingApproval(existing);
        }
        const id = newApprovalId();
        const expiresAt = current + APPROVAL_TTL_MS;
        const slug = req.receptionistSlug ?? null;
        await tx.run(
          `insert into approvals
             (id, operation, receptionist_slug, input_json, input_hash, summary, surface, created_at, expires_at, status)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [id, req.operation, slug, inputJson, inputHash, req.summary, req.surface, current, expiresAt],
        );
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
        };
      });
    },

    async listPending(): Promise<PendingApproval[]> {
      const current = now();
      return store.transaction(async (tx) => {
        await expireStale(tx, current);
        const rows = await tx.all<ApprovalRow>(
          "select * from approvals where status = 'pending' order by created_at asc",
        );
        return rows.map(toPendingApproval);
      });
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

    async markExpired(id: string, approver?: string): Promise<PendingApproval> {
      const current = now();
      const safeApprover = approver !== undefined ? sanitizeApprover(approver) : undefined;
      const decided = await store.transaction(async (tx) => {
        const row = await tx.get<ApprovalRow>('select * from approvals where id = ?', [id]);
        if (row === undefined) throw new Error(`Approval ${id} not found`);
        await decide(tx, id, 'expired');
        await writeSystemAudit(tx, {
          kind: APPROVAL_REFUSED,
          operation: row.operation,
          approvalId: id,
          requestingSurface: row.surface as AuditSurface,
          ...(safeApprover !== undefined ? { approver: safeApprover } : {}),
          at: new Date(current).toISOString(),
        });
        return toPendingApproval({ ...row, status: 'expired' });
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
