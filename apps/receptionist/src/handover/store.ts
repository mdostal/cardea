// Screening handovers and per-contact knowledge levels (D27, D54, D55, D58, D68).
// Another product hands a person over for screening (who, thread so far, what they asked for);
// Cardea keeps each contact's knowledge level and why, and hands them back with the outcome.
import { randomUUID } from 'node:crypto';
import { normaliseProfile } from '../channels/text/linkedin-profile.js';
import type { KnowledgeLevel } from '../knowledge/catalogue.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { type HandoverPerson, handoverContactId } from './identity.js';

export const HANDOVER_STATUSES = ['waiting', 'handed_back'] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];

export const HANDOVER_OUTCOMES = ['approved', 'booked', 'declined', 'message_taken', 'not_a_fit'] as const;
export type HandoverOutcome = (typeof HANDOVER_OUTCOMES)[number];

export const THREAD_SPEAKERS = ['person', 'operator', 'other'] as const;
export type ThreadSpeaker = (typeof THREAD_SPEAKERS)[number];

export interface ThreadTurn {
  speaker: ThreadSpeaker;
  text: string;
  at?: string | undefined;
}

export interface HandoverRecord {
  id: string;
  source: string;
  contact_id: string;
  person_name: string;
  person_email: string | null;
  person_phone: string | null;
  person_profile: string | null;
  thread: ThreadTurn[];
  asked_for: string;
  status: HandoverStatus;
  outcome: HandoverOutcome | null;
  outcome_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContactLevelRecord {
  contact_id: string;
  person_name: string;
  level: string;
  reason: string;
  handover_id: string | null;
  handover_source: string | null;
  handover_status: HandoverStatus | null;
  updated_at: string;
}

type HandoverRow = Omit<HandoverRecord, 'thread'> & { thread_json: string };

export function contactStore(store: ReceptionistStore) {
  const { installMemory, contactSalt, receptionistId } = store;
  if (!installMemory || !contactSalt) throw new Error('Install contact storage is unavailable.');
  return { db: installMemory, salt: contactSalt, receptionistId };
}

// Levels are shared, but a handover and its status are visible only on its own desk.
const levelSelect = `SELECT cl.contact_id, cl.person_name, cl.level, cl.reason, cl.updated_at,
       h.id AS handover_id, h.source AS handover_source, h.status AS handover_status
  FROM contact_levels cl
  LEFT JOIN handovers h ON h.id = cl.handover_id AND h.receptionist_id = ?`;

function readLevel(db: Store, receptionistId: string, contactId: string) {
  return db.get<ContactLevelRecord>(`${levelSelect} WHERE cl.contact_id = ?`, [receptionistId, contactId]);
}

function readHandover(db: Store, receptionistId: string, id: string) {
  return db.get<HandoverRow>('SELECT * FROM handovers WHERE receptionist_id = ? AND id = ?', [receptionistId, id]);
}

function rowToHandover(row: HandoverRow): HandoverRecord {
  const thread = JSON.parse(row.thread_json) as ThreadTurn[];
  return {
    id: row.id,
    source: row.source,
    contact_id: row.contact_id,
    person_name: row.person_name,
    person_email: row.person_email,
    person_phone: row.person_phone,
    person_profile: row.person_profile,
    thread,
    asked_for: row.asked_for,
    status: row.status,
    outcome: row.outcome,
    outcome_reason: row.outcome_reason,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function handOverIn(
  store: ReceptionistStore,
  input: {
    source: string;
    person: HandoverPerson;
    thread: readonly ThreadTurn[];
    asked_for: string;
    initial_level: string;
  },
  now = new Date().toISOString(),
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord }> {
  const { db, salt, receptionistId } = contactStore(store);
  const contactId = handoverContactId(salt, input.person);
  const id = `ho_${randomUUID()}`;
  const personName = input.person.name?.trim() ?? '';
  const personEmail = input.person.email?.trim().toLowerCase() ?? null;
  const personPhone = input.person.phone?.trim() ?? null;
  const personProfile =
    input.person.profile !== undefined
      ? (normaliseProfile(input.person.profile) ?? input.person.profile.trim().toLowerCase())
      : null;
  const threadJson = JSON.stringify(input.thread);
  const initialReason = `Handed over by ${input.source}: ${input.asked_for}`;

  return db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO handovers
         (id, receptionist_id, source, contact_id, person_name, person_email, person_phone, person_profile,
          thread_json, asked_for, status, outcome, outcome_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', NULL, NULL, ?, ?)`,
      [
        id,
        receptionistId,
        input.source,
        contactId,
        personName,
        personEmail,
        personPhone,
        personProfile,
        threadJson,
        input.asked_for,
        now,
        now,
      ],
    );

    // A new request can refresh the handover, never replace an existing decision.
    await tx.run(
      `INSERT INTO contact_levels (contact_id, source_receptionist_id, person_name, level, reason, handover_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(contact_id) DO UPDATE SET
         person_name = COALESCE(NULLIF(excluded.person_name, ''), contact_levels.person_name),
         handover_id = excluded.handover_id`,
      [contactId, receptionistId, personName, input.initial_level, initialReason, id, now],
    );

    const handoverRow = await readHandover(tx, receptionistId, id);
    const levelRow = await readLevel(tx, receptionistId, contactId);
    if (!handoverRow || !levelRow) throw new Error('Failed to persist handover.');
    return { handover: rowToHandover(handoverRow), contact_level: levelRow };
  });
}

export async function handOverOut(
  store: ReceptionistStore,
  input: {
    id: string;
    outcome: HandoverOutcome;
    reason: string;
    level?: string | undefined;
  },
  now = new Date().toISOString(),
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord } | undefined> {
  const { db, receptionistId } = contactStore(store);
  return db.transaction(async (tx) => {
    const handover = await tx.get<HandoverRow>(
      `UPDATE handovers
       SET status = 'handed_back', outcome = ?, outcome_reason = ?, updated_at = ?
       WHERE id = ? AND receptionist_id = ? RETURNING *`,
      [input.outcome, input.reason, now, input.id, receptionistId],
    );
    if (!handover) return undefined;

    if (input.level !== undefined) {
      await tx.run(
        `UPDATE contact_levels SET source_receptionist_id = ?, level = ?, reason = ?, handover_id = ?, updated_at = ?
         WHERE contact_id = ?`,
        [receptionistId, input.level, input.reason, input.id, now, handover.contact_id],
      );
    }

    const level = await readLevel(tx, receptionistId, handover.contact_id);
    if (!level) throw new Error('Missing contact level for handover.');
    return { handover: rowToHandover(handover), contact_level: level };
  });
}

export async function showHandover(
  store: ReceptionistStore,
  id: string,
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord | null } | undefined> {
  const { db, receptionistId } = contactStore(store);
  const row = await readHandover(db, receptionistId, id);
  if (!row) return undefined;
  const levelRow = await readLevel(db, receptionistId, row.contact_id);
  return { handover: rowToHandover(row), contact_level: levelRow ?? null };
}

export async function setContactLevel(
  store: ReceptionistStore,
  input: {
    contact_id: string;
    person_name?: string | undefined;
    level: string;
    reason: string;
  },
  now = new Date().toISOString(),
): Promise<ContactLevelRecord> {
  const { db, receptionistId } = contactStore(store);
  return db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO contact_levels (contact_id, source_receptionist_id, person_name, level, reason, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(contact_id) DO UPDATE SET
         source_receptionist_id = excluded.source_receptionist_id,
         person_name = COALESCE(NULLIF(excluded.person_name, ''), contact_levels.person_name),
         level = excluded.level, reason = excluded.reason, updated_at = excluded.updated_at`,
      [input.contact_id, receptionistId, input.person_name?.trim() ?? '', input.level, input.reason, now],
    );
    const row = await readLevel(tx, receptionistId, input.contact_id);
    if (!row) throw new Error('Failed to persist contact level.');
    return row;
  });
}

export async function listContactLevels(
  store: ReceptionistStore,
  levels: readonly KnowledgeLevel[],
  filter?: { level?: string | undefined; contact_id?: string | undefined },
): Promise<{
  levels: { id: string; name: string; kind: KnowledgeLevel['kind']; count: number }[];
  contacts: ContactLevelRecord[];
}> {
  const { db, receptionistId } = contactStore(store);
  const level = filter?.level ?? null;
  const contactId = filter?.contact_id ?? null;
  const rows = await db.all<ContactLevelRecord>(
    `${levelSelect}
     WHERE (? IS NULL OR cl.level = ?) AND (? IS NULL OR cl.contact_id = ?)
     ORDER BY cl.updated_at DESC, cl.contact_id ASC`,
    [receptionistId, level, level, contactId, contactId],
  );

  const counts = new Map<string, number>();
  const allCounts = await db.all<{ level: string; cnt: number }>(
    'SELECT level, COUNT(*) AS cnt FROM contact_levels GROUP BY level',
  );
  for (const r of allCounts) counts.set(r.level, r.cnt);

  return {
    levels: levels.map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind,
      count: counts.get(l.id) ?? 0,
    })),
    contacts: rows,
  };
}

/** The level the operator gave one contact, or null; null too when install contact storage is absent. */
export async function contactLevelOf(store: ReceptionistStore, contactId: string): Promise<string | null> {
  if (!store.installMemory || !store.contactSalt) return null;
  const { db, receptionistId } = contactStore(store);
  return (await readLevel(db, receptionistId, contactId))?.level ?? null;
}
