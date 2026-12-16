// Screening handovers and per-contact knowledge levels (D27, D54, D55, D58, D68).
// Another product hands a person over for screening (who, thread so far, what they asked for);
// Cardea keeps each contact's knowledge level and why, and hands them back with the outcome.
import { randomUUID } from 'node:crypto';
import { normaliseProfile } from '../adapters/channel/linkedin-paste.js';
import type { KnowledgeLevel } from '../knowledge/catalogue.js';
import type { Store } from '../store/sqlite.js';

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

export interface HandoverPerson {
  name?: string | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  profile?: string | undefined;
}

export interface HandoverRecord {
  id: string;
  source: string;
  contact_key: string;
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
  contact_key: string;
  person_name: string;
  level: string;
  reason: string;
  handover_id: string | null;
  handover_source: string | null;
  handover_status: HandoverStatus | null;
  updated_at: string;
}

interface HandoverRow {
  id: string;
  source: string;
  contact_key: string;
  person_name: string;
  person_email: string | null;
  person_phone: string | null;
  person_profile: string | null;
  thread_json: string;
  asked_for: string;
  status: HandoverStatus;
  outcome: HandoverOutcome | null;
  outcome_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface ContactLevelRow {
  contact_key: string;
  person_name: string;
  level: string;
  reason: string;
  handover_id: string | null;
  handover_source: string | null;
  handover_status: HandoverStatus | null;
  updated_at: string;
}

/** Normalises a person's identifier into a stable contact key. */
export function normaliseContactKey(person: {
  email?: string | undefined;
  phone?: string | undefined;
  profile?: string | undefined;
}): string {
  if (person.email !== undefined && person.email.trim() !== '') {
    return `email:${person.email.trim().toLowerCase()}`;
  }
  if (person.phone !== undefined && person.phone.trim() !== '') {
    return `phone:${person.phone.trim()}`;
  }
  if (person.profile !== undefined && person.profile.trim() !== '') {
    const norm = normaliseProfile(person.profile) ?? person.profile.trim().toLowerCase();
    return `profile:${norm}`;
  }
  throw new Error('A person needs email, phone, or profile.');
}

function rowToHandover(row: HandoverRow): HandoverRecord {
  const thread = JSON.parse(row.thread_json) as ThreadTurn[];
  return {
    id: row.id,
    source: row.source,
    contact_key: row.contact_key,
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
  store: Store,
  input: {
    source: string;
    person: HandoverPerson;
    thread: readonly ThreadTurn[];
    asked_for: string;
    initial_level: string;
  },
  now = new Date().toISOString(),
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord }> {
  const contactKey = normaliseContactKey(input.person);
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

  return store.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO handovers
         (id, source, contact_key, person_name, person_email, person_phone, person_profile,
          thread_json, asked_for, status, outcome, outcome_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', NULL, NULL, ?, ?)`,
      [
        id,
        input.source,
        contactKey,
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

    const existing = await tx.get<{ level: string; reason: string; person_name: string }>(
      'SELECT level, reason, person_name FROM contact_levels WHERE contact_key = ?',
      [contactKey],
    );

    if (existing === undefined) {
      await tx.run(
        `INSERT INTO contact_levels (contact_key, person_name, level, reason, handover_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [contactKey, personName, input.initial_level, initialReason, id, now],
      );
    } else {
      await tx.run(
        `UPDATE contact_levels
         SET person_name = CASE WHEN ? != '' THEN ? ELSE person_name END,
             handover_id = ?,
             updated_at = ?
         WHERE contact_key = ?`,
        [personName, personName, id, now, contactKey],
      );
    }

    const handoverRow = await tx.get<HandoverRow>('SELECT * FROM handovers WHERE id = ?', [id]);
    const levelRow = await tx.get<ContactLevelRow>(
      `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
              h.source AS handover_source, h.status AS handover_status, cl.updated_at
       FROM contact_levels cl
       LEFT JOIN handovers h ON h.id = cl.handover_id
       WHERE cl.contact_key = ?`,
      [contactKey],
    );
    if (!handoverRow || !levelRow) throw new Error('Failed to persist handover.');
    return { handover: rowToHandover(handoverRow), contact_level: levelRow };
  });
}

export async function handOverOut(
  store: Store,
  input: {
    id: string;
    outcome: HandoverOutcome;
    reason: string;
    level?: string | undefined;
  },
  now = new Date().toISOString(),
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord } | undefined> {
  return store.transaction(async (tx) => {
    const existing = await tx.get<HandoverRow>('SELECT * FROM handovers WHERE id = ?', [input.id]);
    if (existing === undefined) return undefined;

    await tx.run(
      `UPDATE handovers
       SET status = 'handed_back', outcome = ?, outcome_reason = ?, updated_at = ?
       WHERE id = ?`,
      [input.outcome, input.reason, now, input.id],
    );

    if (input.level !== undefined) {
      await tx.run(
        `INSERT INTO contact_levels (contact_key, person_name, level, reason, handover_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(contact_key) DO UPDATE SET
           level = excluded.level,
           reason = excluded.reason,
           handover_id = excluded.handover_id,
           updated_at = excluded.updated_at`,
        [existing.contact_key, existing.person_name, input.level, input.reason, input.id, now],
      );
    }

    const handoverRow = await tx.get<HandoverRow>('SELECT * FROM handovers WHERE id = ?', [input.id]);
    const levelRow = await tx.get<ContactLevelRow>(
      `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
              h.source AS handover_source, h.status AS handover_status, cl.updated_at
       FROM contact_levels cl
       LEFT JOIN handovers h ON h.id = cl.handover_id
       WHERE cl.contact_key = ?`,
      [existing.contact_key],
    );
    if (!handoverRow || !levelRow) return undefined;
    return { handover: rowToHandover(handoverRow), contact_level: levelRow };
  });
}

export async function showHandover(
  store: Store,
  id: string,
): Promise<{ handover: HandoverRecord; contact_level: ContactLevelRecord | null } | undefined> {
  const row = await store.get<HandoverRow>('SELECT * FROM handovers WHERE id = ?', [id]);
  if (row === undefined) return undefined;
  const levelRow = await store.get<ContactLevelRow>(
    `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
            h.source AS handover_source, h.status AS handover_status, cl.updated_at
     FROM contact_levels cl
     LEFT JOIN handovers h ON h.id = cl.handover_id
     WHERE cl.contact_key = ?`,
    [row.contact_key],
  );
  return { handover: rowToHandover(row), contact_level: levelRow ?? null };
}

export async function setContactLevel(
  store: Store,
  input: {
    contact_key: string;
    person_name?: string | undefined;
    level: string;
    reason: string;
  },
  now = new Date().toISOString(),
): Promise<ContactLevelRecord> {
  const personName = input.person_name?.trim() ?? '';
  await store.run(
    `INSERT INTO contact_levels (contact_key, person_name, level, reason, handover_id, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?)
     ON CONFLICT(contact_key) DO UPDATE SET
       person_name = CASE WHEN excluded.person_name != '' THEN excluded.person_name ELSE contact_levels.person_name END,
       level = excluded.level,
       reason = excluded.reason,
       updated_at = excluded.updated_at`,
    [input.contact_key, personName, input.level, input.reason, now],
  );
  const row = await store.get<ContactLevelRow>(
    `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
            h.source AS handover_source, h.status AS handover_status, cl.updated_at
     FROM contact_levels cl
     LEFT JOIN handovers h ON h.id = cl.handover_id
     WHERE cl.contact_key = ?`,
    [input.contact_key],
  );
  if (!row) throw new Error('Failed to persist contact level.');
  return row;
}

export async function listContactLevels(
  store: Store,
  levels: readonly KnowledgeLevel[],
  filter?: { level?: string | undefined },
): Promise<{
  levels: { id: string; name: string; kind: KnowledgeLevel['kind']; count: number }[];
  contacts: ContactLevelRecord[];
}> {
  const rows =
    filter?.level !== undefined
      ? await store.all<ContactLevelRow>(
          `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
                  h.source AS handover_source, h.status AS handover_status, cl.updated_at
           FROM contact_levels cl
           LEFT JOIN handovers h ON h.id = cl.handover_id
           WHERE cl.level = ?
           ORDER BY cl.updated_at DESC, cl.contact_key ASC`,
          [filter.level],
        )
      : await store.all<ContactLevelRow>(
          `SELECT cl.contact_key, cl.person_name, cl.level, cl.reason, cl.handover_id,
                  h.source AS handover_source, h.status AS handover_status, cl.updated_at
           FROM contact_levels cl
           LEFT JOIN handovers h ON h.id = cl.handover_id
           ORDER BY cl.updated_at DESC, cl.contact_key ASC`,
        );

  const counts = new Map<string, number>();
  const allCounts = await store.all<{ level: string; cnt: number }>(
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
