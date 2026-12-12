// The audit writer (B2.5). Rows carry typed columns only: kind, actor, timestamp, receptionist id
// and an opaque row id. There is no free-text column, so a secret, a body or text from outside has
// nowhere to go; a row with any other field is refused.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../store/sqlite.js';

export const AUDIT_KINDS = [
  'receptionist_created',
  'receptionist_blocked',
  'receptionist_ready',
  'call_recorded',
  'message_read',
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_ACTORS = ['operator', 'system'] as const;
export type AuditActor = (typeof AUDIT_ACTORS)[number];

const opaqueId = z.uuid();

/** A record or adapter id (a call, message, runtime or model id): no spaces, no free text. */
const typedId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

const auditRow = z.strictObject({
  kind: z.enum(AUDIT_KINDS),
  actor: z.enum(AUDIT_ACTORS),
  receptionistId: opaqueId,
  at: z.iso.datetime().optional(),
  id: opaqueId.optional(),
  /** The call or message the row is about (`call_recorded`, `message_read`; migration 0004). */
  subjectId: typedId.optional(),
  outcomeKind: z.enum(['forwarded', 'message_taken', 'ended']).optional(),
  runtimeId: typedId.optional(),
  modelId: typedId.optional(),
});

/** One `audit_log` row in a receptionist's own file. */
export type AuditRow = z.infer<typeof auditRow>;

const systemAuditRow = z.strictObject({
  kind: z.enum(AUDIT_KINDS),
  receptionistId: opaqueId.optional(),
  at: z.iso.datetime().optional(),
  id: opaqueId.optional(),
});

/** One `system_audit` row in the registry. */
export type SystemAuditRow = z.infer<typeof systemAuditRow>;

export const newOpaqueId = (): string => randomUUID();

function parse<T>(schema: z.ZodType<T>, row: unknown): T {
  const result = schema.safeParse(row);
  if (!result.success) {
    // Name the fields only; a value may be the very thing that must not be written.
    const fields = result.error.issues.map((issue) => issue.path.join('.') || '(row)').join(', ');
    throw new Error(`audit row refused: ${fields} not allowed or not typed as expected`);
  }
  return result.data;
}

/** Writes an `audit_log` row through a receptionist's Store (or a transaction on it). */
export async function writeAudit(store: Store, row: AuditRow): Promise<void> {
  const r = parse(auditRow, row);
  const base = [r.id ?? newOpaqueId(), r.kind, r.actor, r.at ?? new Date().toISOString(), r.receptionistId];
  const typed = [r.subjectId, r.outcomeKind, r.runtimeId, r.modelId];
  if (typed.every((value) => value === undefined)) {
    await store.run('insert into audit_log (id, kind, actor, at, receptionist_id) values (?, ?, ?, ?, ?)', base);
    return;
  }
  // The typed record columns exist from receptionist migration 0004 on.
  await store.run(
    'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, outcome_kind, runtime_id, model_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [...base, ...typed.map((value) => value ?? null)],
  );
}

/** Writes a `system_audit` row through the registry Store (or a transaction on it). */
export async function writeSystemAudit(store: Store, row: SystemAuditRow): Promise<void> {
  const r = parse(systemAuditRow, row);
  await store.run('insert into system_audit (id, kind, at, receptionist_id) values (?, ?, ?, ?)', [
    r.id ?? newOpaqueId(),
    r.kind,
    r.at ?? new Date().toISOString(),
    r.receptionistId ?? null,
  ]);
}

/**
 * Records a creation in both audits. Two files cannot share a transaction, so the `audit_log` row
 * commits first in the receptionist's file and then one registry transaction runs `inRegistry`
 * (the caller's registry insert) and writes the `system_audit` row: the registry is the commit point.
 */
export async function recordReceptionistCreated(
  receptionist: Store,
  registry: Store,
  event: { receptionistId: string; actor: AuditActor; at?: string },
  inRegistry?: (tx: Store) => Promise<void>,
): Promise<void> {
  const at = event.at ?? new Date().toISOString();
  await receptionist.transaction((tx) =>
    writeAudit(tx, { kind: 'receptionist_created', actor: event.actor, receptionistId: event.receptionistId, at }),
  );
  await registry.transaction(async (tx) => {
    if (inRegistry) await inRegistry(tx);
    await writeSystemAudit(tx, { kind: 'receptionist_created', receptionistId: event.receptionistId, at });
  });
}
