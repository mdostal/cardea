// Control-surface audit helpers (F6b, B6b.10, B6b.28).
// Records successful mutating operations and rate-limited denied calls in `system_audit`
// with `via`, `client` (capped at 64 chars) and `token_id`.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import {
  type AuditSurface,
  type DeniedAuditLimiter,
  type DeniedCode,
  OPERATION_EXECUTED,
  sanitizeClientName,
  writeSystemAudit,
} from '../log/audit.js';
import { migrate } from '../store/migrate.js';
import { openStore } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';

/** Writes an `operation_executed` row to `system_audit` when the instance database exists. */
export async function recordOperationAudit(opts: {
  home: HomePath;
  operation: string;
  via: AuditSurface;
  client?: string;
  tokenId?: string;
  receptionistId?: string;
}): Promise<void> {
  const dbPath = join(opts.home, INSTANCE_DB);
  if (!existsSync(dbPath)) return;
  const store = await openStore(dbPath, { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    const client = sanitizeClientName(opts.client);
    await writeSystemAudit(store, {
      kind: OPERATION_EXECUTED,
      operation: opts.operation,
      via: opts.via,
      ...(client !== undefined ? { client } : {}),
      ...(opts.tokenId !== undefined ? { tokenId: opts.tokenId } : {}),
      ...(opts.receptionistId !== undefined ? { receptionistId: opts.receptionistId } : {}),
    });
  } finally {
    await store.close();
  }
}

/** Records a rate-limited `denied` row in `system_audit` when the instance database exists. */
export async function recordDeniedAudit(
  limiter: DeniedAuditLimiter,
  opts: {
    home: HomePath;
    bucketKey: string;
    via: AuditSurface;
    deniedCode: DeniedCode;
    operation?: string;
    client?: string;
    tokenId?: string;
  },
): Promise<'recorded' | 'dropped' | 'skipped'> {
  const dbPath = join(opts.home, INSTANCE_DB);
  if (!existsSync(dbPath)) return 'skipped';
  const store = await openStore(dbPath, { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await limiter.record(store, {
      bucketKey: opts.bucketKey,
      via: opts.via,
      deniedCode: opts.deniedCode,
      ...(opts.operation !== undefined ? { operation: opts.operation } : {}),
      ...(opts.client !== undefined ? { client: opts.client } : {}),
      ...(opts.tokenId !== undefined ? { tokenId: opts.tokenId } : {}),
    });
  } finally {
    await store.close();
  }
}
