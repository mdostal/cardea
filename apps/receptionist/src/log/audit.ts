// The audit writer (B2.5). Rows carry typed columns only: kind, actor, timestamp, receptionist id
// and an opaque row id; an `adapter_selected` row also carries a session id and an adapter id, both
// checked against an id grammar. There is no free-text column, so a secret, a body or text from
// outside has nowhere to go; a row with any other field is refused.
import { randomUUID } from 'node:crypto';
import { isAdapterId } from '@cardea/conversation';
import { z } from 'zod';
import type { Store } from '../store/sqlite.js';

/** Kinds about a receptionist as a whole. `receptionist_recovered` is an adopted directory (B2.11, B2.16). */
export const LIFECYCLE_AUDIT_KINDS = [
  'receptionist_created',
  'receptionist_recovered',
  'receptionist_blocked',
  'receptionist_ready',
] as const;

/**
 * The directory of a receptionist that was never registered was removed: a leftover work directory
 * or a rolled-back create. Only `system_audit` holds it, with no receptionist id.
 */
export const UNFINISHED_RECEPTIONIST_REMOVED = 'unfinished_receptionist_removed';

/** The service started with the public listener on (B3.5). An install-level row: it names no receptionist. */
export const PUBLIC_LISTENER_ENABLED = 'public_listener_enabled';

/** The operator token was rotated (B3.11). An install-level row; it never holds the token or its id. */
export const TOKEN_ROTATED = 'token_rotated';

/**
 * Browser sessions (ui-auth-session): five wrong pairing codes in a minute locked pairing; a browser
 * signed in with a pairing code; a browser session was revoked. Install-level rows; none holds a
 * code, a token or a device label.
 */
export const UI_PAIRING_LOCKED = 'ui_pairing_locked';
export const UI_SESSION_CREATED = 'ui_session_created';
export const UI_SESSION_REVOKED = 'ui_session_revoked';

/** Install-level kinds: rows that name no receptionist. */
export const INSTALL_AUDIT_KINDS = [
  PUBLIC_LISTENER_ENABLED,
  TOKEN_ROTATED,
  UI_PAIRING_LOCKED,
  UI_SESSION_CREATED,
  UI_SESSION_REVOKED,
] as const;
export type InstallAuditKind = (typeof INSTALL_AUDIT_KINDS)[number];

/** Every kind `system_audit` holds. */
export const SYSTEM_AUDIT_KINDS = [
  ...LIFECYCLE_AUDIT_KINDS,
  UNFINISHED_RECEPTIONIST_REMOVED,
  ...INSTALL_AUDIT_KINDS,
] as const;
export type SystemAuditKind = (typeof SYSTEM_AUDIT_KINDS)[number];

/** The resolver selected an adapter for a session (B4.34). */
export const ADAPTER_SELECTED = 'adapter_selected';

/** A call was recorded at call end, and a message was first marked read (s1-call-records-ops). */
export const RECORD_AUDIT_KINDS = ['call_recorded', 'message_read'] as const;

export const AUDIT_KINDS = [
  ...LIFECYCLE_AUDIT_KINDS,
  UNFINISHED_RECEPTIONIST_REMOVED,
  ADAPTER_SELECTED,
  ...RECORD_AUDIT_KINDS,
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_ACTORS = ['operator', 'system'] as const;
export type AuditActor = (typeof AUDIT_ACTORS)[number];

const opaqueId = z.uuid();

/** A record or adapter id (a call, message, runtime or model id): no spaces, no free text. */
const typedId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** A session id: an id, never free text (the shape of an event id). */
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** An adapter id, `<capability>.<name>`, under the engine's adapter id grammar. */
const adapterId = z.string().max(64).refine(isAdapterId);

const auditRow = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(LIFECYCLE_AUDIT_KINDS),
    actor: z.enum(AUDIT_ACTORS),
    receptionistId: opaqueId,
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
  }),
  z.strictObject({
    kind: z.literal(ADAPTER_SELECTED),
    actor: z.enum(AUDIT_ACTORS),
    receptionistId: opaqueId,
    sessionId,
    adapterId,
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
  }),
  z.strictObject({
    kind: z.enum(RECORD_AUDIT_KINDS),
    actor: z.enum(AUDIT_ACTORS),
    receptionistId: opaqueId,
    /** The call or message the row is about (migration 0004). */
    subjectId: typedId,
    outcomeKind: z.enum(['forwarded', 'message_taken', 'ended']).optional(),
    runtimeId: typedId.optional(),
    modelId: typedId.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
  }),
]);

/** One `audit_log` row in a receptionist's own file. */
export type AuditRow = z.infer<typeof auditRow>;

const systemAuditRow = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum([...LIFECYCLE_AUDIT_KINDS, UNFINISHED_RECEPTIONIST_REMOVED]),
    receptionistId: opaqueId.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
  }),
  z.strictObject({
    kind: z.enum(INSTALL_AUDIT_KINDS),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
  }),
]);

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
  if (r.kind === ADAPTER_SELECTED) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, session_id, adapter_id) values (?, ?, ?, ?, ?, ?, ?)',
      [...base, r.sessionId, r.adapterId],
    );
    return;
  }
  if (r.kind === 'call_recorded' || r.kind === 'message_read') {
    // The typed record columns exist from receptionist migration 0004 on.
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, outcome_kind, runtime_id, model_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId, r.outcomeKind ?? null, r.runtimeId ?? null, r.modelId ?? null],
    );
    return;
  }
  await store.run('insert into audit_log (id, kind, actor, at, receptionist_id) values (?, ?, ?, ?, ?)', base);
}

/** Writes a `system_audit` row through the registry Store (or a transaction on it). */
export async function writeSystemAudit(store: Store, row: SystemAuditRow): Promise<void> {
  const r = parse(systemAuditRow, row);
  await store.run('insert into system_audit (id, kind, at, receptionist_id) values (?, ?, ?, ?)', [
    r.id ?? newOpaqueId(),
    r.kind,
    r.at ?? new Date().toISOString(),
    'receptionistId' in r ? (r.receptionistId ?? null) : null,
  ]);
}

/**
 * Records a creation (or, with `kind`, the adoption of a directory) in both audits. Two files cannot share a transaction, so the `audit_log` row
 * commits first in the receptionist's file and then one registry transaction runs `inRegistry`
 * (the caller's registry insert) and writes the `system_audit` row: the registry is the commit point.
 */
export async function recordReceptionistCreated(
  receptionist: Store,
  registry: Store,
  event: {
    receptionistId: string;
    actor: AuditActor;
    at?: string;
    kind?: 'receptionist_created' | 'receptionist_recovered';
  },
  inRegistry?: (tx: Store) => Promise<void>,
): Promise<void> {
  const at = event.at ?? new Date().toISOString();
  const kind = event.kind ?? 'receptionist_created';
  await receptionist.transaction((tx) =>
    writeAudit(tx, { kind, actor: event.actor, receptionistId: event.receptionistId, at }),
  );
  await registry.transaction(async (tx) => {
    if (inRegistry) await inRegistry(tx);
    await writeSystemAudit(tx, { kind, receptionistId: event.receptionistId, at });
  });
}
