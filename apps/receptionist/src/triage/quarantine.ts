// The quarantine (PANT-2942, S13.7, G28): messages triage routed to quarantine_scam, kept per
// receptionist with their signals. A quarantined thread is never replied to (held replies refuse it)
// and never booked. Only the operator releases one, through the protected `quarantine.release`.
// Sender, subject and excerpt came from outside: they are stored and shown as untrusted data.
import { randomUUID } from 'node:crypto';
import { dropForQuarantine } from '../replies/tidy.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import type { FoundSignal, TriageInput } from './types.js';

/** The most characters of the body kept for the operator to look at. */
export const QUARANTINE_EXCERPT_MAX = 2000;
const FIELD_MAX = 320;

export interface QuarantineEntry {
  id: string;
  channelId: string;
  threadId: string;
  messageId: string | null;
  senderAddress: string;
  senderName: string | null;
  subject: string | null;
  excerpt: string;
  signals: FoundSignal[];
  notes: string[];
  knownContact: boolean;
  state: 'quarantined' | 'released';
  quarantinedAt: string;
  releasedAt: string | null;
  releasedBy: string | null;
}

interface Row {
  id: string;
  channel_id: string;
  thread_id: string;
  message_id: string;
  sender_address: string;
  sender_name: string | null;
  subject: string | null;
  excerpt: string;
  signals_json: string;
  notes_json: string;
  known_contact: number;
  state: 'quarantined' | 'released';
  quarantined_at: string;
  released_at: string | null;
  released_by: string | null;
}

function parseArray<T>(json: string): T[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

const toEntry = (row: Row): QuarantineEntry => ({
  id: row.id,
  channelId: row.channel_id,
  threadId: row.thread_id,
  messageId: row.message_id === '' ? null : row.message_id,
  senderAddress: row.sender_address,
  senderName: row.sender_name,
  subject: row.subject,
  excerpt: row.excerpt,
  signals: parseArray<FoundSignal>(row.signals_json),
  notes: parseArray<string>(row.notes_json),
  knownContact: row.known_contact === 1,
  state: row.state,
  quarantinedAt: row.quarantined_at,
  releasedAt: row.released_at,
  releasedBy: row.released_by,
});

// Control characters except tab and newline, so the excerpt keeps its lines.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const clip = (text: string, max: number) => text.replace(CONTROL, '').slice(0, max);

/**
 * Stores one quarantined message and drops any reply held for its thread. The same message stored
 * twice keeps its first entry. Returns the entry's id.
 */
export async function quarantineMessage(
  store: Store,
  input: TriageInput,
  found: { signals: readonly FoundSignal[]; notes: readonly string[] },
  now: Date = new Date(),
): Promise<{ id: string; created: boolean }> {
  const at = now.toISOString();
  const salt = await ensureContactSalt(store);
  return store.transaction(async (tx) => {
    const messageId = input.messageId ?? '';
    const existing = await tx.get<{ id: string }>(
      'SELECT id FROM quarantine WHERE channel_id=? AND thread_id=? AND message_id=?',
      [input.channel.id, input.thread, messageId],
    );
    if (existing) return { id: existing.id, created: false };
    const id = `qrn_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await tx.run(
      `INSERT INTO quarantine (id, channel_id, thread_id, message_id, sender_address, sender_name, subject, excerpt,
        signals_json, notes_json, known_contact, state, quarantined_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?)`,
      [
        id,
        input.channel.id,
        input.thread,
        messageId,
        clip(input.from.address, FIELD_MAX),
        input.from.displayName === undefined ? null : clip(input.from.displayName, FIELD_MAX),
        input.subject === undefined ? null : clip(input.subject, FIELD_MAX),
        clip(input.body, QUARANTINE_EXCERPT_MAX),
        JSON.stringify(found.signals),
        JSON.stringify(found.notes),
        input.contact === undefined ? 0 : 1,
        at,
      ],
    );
    // A reply drafted before the quarantine is never sent.
    await dropForQuarantine(tx, salt, input.channel.id, input.thread, at);
    return { id, created: true };
  });
}

/** True while any message of the thread is quarantined: nothing is drafted, sent or booked for it. */
export async function threadQuarantined(store: Store, channelId: string, threadId: string): Promise<boolean> {
  const row = await store.get(
    "SELECT 1 AS q FROM quarantine WHERE channel_id=? AND thread_id=? AND state='quarantined' LIMIT 1",
    [channelId, threadId],
  );
  return row !== undefined;
}

/** True when the operator released a message of the thread and none is quarantined now. */
export async function threadReleased(store: Store, channelId: string, threadId: string): Promise<boolean> {
  const row = await store.get<{ quarantined: number; released: number }>(
    `SELECT sum(state='quarantined') AS quarantined, sum(state='released') AS released
     FROM quarantine WHERE channel_id=? AND thread_id=?`,
    [channelId, threadId],
  );
  return (row?.released ?? 0) > 0 && (row?.quarantined ?? 0) === 0;
}

export async function listQuarantine(
  store: Store,
  opts: { state?: 'quarantined' | 'released'; limit?: number } = {},
): Promise<QuarantineEntry[]> {
  const rows = await store.all<Row>(
    `SELECT * FROM quarantine ${opts.state ? 'WHERE state=?' : ''} ORDER BY quarantined_at DESC, id LIMIT ?`,
    opts.state ? [opts.state, opts.limit ?? 50] : [opts.limit ?? 50],
  );
  return rows.map(toEntry);
}

export async function getQuarantined(store: Store, id: string): Promise<QuarantineEntry | undefined> {
  const row = await store.get<Row>('SELECT * FROM quarantine WHERE id=?', [id]);
  return row ? toEntry(row) : undefined;
}

/** Releases one quarantined message. Only `quarantine.release`, after a person approved it, calls this. */
export async function releaseQuarantined(
  store: Store,
  id: string,
  by: string,
  now: Date = new Date(),
): Promise<{ ok: true; entry: QuarantineEntry } | { ok: false; reason: 'not_found' | 'already_released' }> {
  const res = await store.run(
    "UPDATE quarantine SET state='released', released_at=?, released_by=? WHERE id=? AND state='quarantined'",
    [now.toISOString(), by, id],
  );
  const entry = await getQuarantined(store, id);
  if (!entry) return { ok: false, reason: 'not_found' };
  if (res.changes === 0) return { ok: false, reason: 'already_released' };
  return { ok: true, entry };
}
