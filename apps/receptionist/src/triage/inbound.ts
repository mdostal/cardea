// The inbound threads the Inbox page shows (PANT-2943, S13.12): the latest triage of each thread, kept
// per receptionist, joined with what else Cardea knows of the thread: its owner (PANT-2937), its newest
// held reply (D61) and its quarantine (PANT-2942). `recordTriage` records a thread each time one of its
// messages is triaged, in every autonomy mode, so observe-only threads show too.
//
// Sender, subject and the short preview came from outside: they are stored clipped and shown only as
// untrusted text. Signals and notes are fixed words from code. Only a short preview of the body is kept;
// the full text stays where the conversation keeps it (its session record).
import { threadKey } from '../outgoing/record.js';
import { dropForQuarantine } from '../replies/tidy.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import { getThreadOwner, type ThreadOwner, type ThreadOwnerSource } from '../threads/owners.js';
import { quarantineMessage } from './quarantine.js';
import type { FoundSignal, TriageDecision, TriageInput, TriageRoute } from './types.js';

/** The most characters of a message body kept as the card's preview. */
export const INBOUND_PREVIEW_MAX = 280;
const FIELD_MAX = 320;

/** The note a quarantine the operator asked for carries, beside the thread's own notes. */
export const OPERATOR_QUARANTINE_NOTE = 'Quarantined by the operator from the Inbox.';

/** Where a thread sits on the Inbox page. */
export const INBOX_LANES = ['open', 'waiting', 'sent', 'quarantined'] as const;
export type InboxLane = (typeof INBOX_LANES)[number];

export interface InboxReply {
  id: string;
  state: 'held' | 'sent' | 'dropped';
  draftText: string;
  editedText: string | null;
  sentText: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface InboxThread {
  channelId: string;
  threadId: string;
  sessionId: string | null;
  senderAddress: string;
  senderName: string | null;
  subject: string | null;
  preview: string;
  route: TriageRoute;
  held: boolean;
  verified: boolean;
  seller: boolean;
  knownContact: boolean;
  signals: FoundSignal[];
  notes: string[];
  receivedAt: string;
  triagedAt: string;
  messages: number;
  owner: ThreadOwner;
  ownerSetBy: ThreadOwnerSource | null;
  quarantine: { id: string; state: 'quarantined' | 'released' } | null;
  reply: InboxReply | null;
  lane: InboxLane;
}

interface InboundRow {
  channel_id: string;
  thread_id: string;
  session_id: string;
  message_id: string;
  sender_address: string;
  sender_name: string | null;
  subject: string | null;
  preview: string;
  route: TriageRoute;
  held: number;
  verified: number;
  seller: number;
  known_contact: number;
  signals_json: string;
  notes_json: string;
  received_at: string;
  triaged_at: string;
  messages: number;
}

interface QuarantineRow {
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
}

interface ReplyRow {
  id: string;
  state: 'held' | 'sending' | 'sent' | 'dropped';
  draft_text: string;
  edited_text: string | null;
  sent_text: string | null;
  created_at: string;
  sent_at: string | null;
}

// Control characters except tab and newline.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const clip = (text: string, max: number) => text.replace(CONTROL, '').slice(0, max);

function parseArray<T>(json: string): T[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

/** Records the triage of one inbound message as its thread's latest. */
export async function recordInbound(
  store: Store,
  input: TriageInput,
  decision: TriageDecision,
  sessionId: string,
  now: Date = new Date(),
): Promise<void> {
  await store.transaction(async (tx) => {
    const result = await tx.run(
      `INSERT INTO inbound_threads (channel_id, thread_id, session_id, message_id, sender_address, sender_name, subject,
       preview, route, held, verified, seller, known_contact, signals_json, notes_json, received_at, triaged_at, messages)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(channel_id, thread_id) DO UPDATE SET
       session_id=excluded.session_id, message_id=excluded.message_id, sender_address=excluded.sender_address,
       sender_name=excluded.sender_name, subject=excluded.subject, preview=excluded.preview, route=excluded.route,
       held=excluded.held, verified=excluded.verified, seller=excluded.seller, known_contact=excluded.known_contact,
       signals_json=excluded.signals_json, notes_json=excluded.notes_json, received_at=excluded.received_at,
       triaged_at=excluded.triaged_at,
       messages=inbound_threads.messages + (inbound_threads.message_id <> excluded.message_id OR excluded.message_id = '') WHERE inbound_threads.message_id <> excluded.message_id OR excluded.message_id = ''`,
      [
        input.channel.id,
        input.thread,
        sessionId,
        input.messageId ?? '',
        clip(input.from.address, FIELD_MAX),
        input.from.displayName === undefined ? null : clip(input.from.displayName, FIELD_MAX),
        input.subject === undefined ? null : clip(input.subject, FIELD_MAX),
        clip(input.body, INBOUND_PREVIEW_MAX),
        decision.route,
        decision.held ? 1 : 0,
        decision.verified ? 1 : 0,
        decision.seller ? 1 : 0,
        input.contact === undefined ? 0 : 1,
        JSON.stringify(decision.signals.map(({ signal, by, note }) => ({ signal, by, note }))),
        JSON.stringify(decision.notes),
        input.receivedAt,
        now.toISOString(),
      ],
    );
    if (result.changes)
      await tx.run(
        `INSERT INTO daily_routes VALUES(?,?,1)
    ON CONFLICT(day,route) DO UPDATE SET total=total+1`,
        [now.toISOString().slice(0, 10), decision.route],
      );
  });
}

async function latestQuarantine(store: Store, channelId: string, threadId: string) {
  return store.get<QuarantineRow>(
    `SELECT * FROM quarantine WHERE channel_id=? AND thread_id=?
     ORDER BY state='quarantined' DESC, quarantined_at DESC, id LIMIT 1`,
    [channelId, threadId],
  );
}

async function latestReply(store: Store, channelId: string, threadId: string): Promise<InboxReply | null> {
  const row = await store.get<ReplyRow>(
    `SELECT id, state, draft_text, edited_text, sent_text, created_at, sent_at FROM held_replies
     WHERE channel_id=? AND thread_id IN (?, ?) ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    // Once it is sent or dropped, a chat thread is kept as a digest (replies/tidy.ts).
    [channelId, threadId, threadKey(await ensureContactSalt(store), channelId, threadId)],
  );
  if (!row) return null;
  return {
    id: row.id,
    state: row.state === 'sending' ? 'held' : row.state,
    draftText: row.draft_text,
    editedText: row.edited_text,
    sentText: row.sent_text,
    createdAt: row.created_at,
    sentAt: row.sent_at,
  };
}

/** Where a thread sits: quarantined first, then a waiting draft, then a sent reply no newer message followed. */
export function laneOf(thread: Pick<InboxThread, 'quarantine' | 'reply' | 'triagedAt'>): InboxLane {
  if (thread.quarantine?.state === 'quarantined') return 'quarantined';
  if (thread.reply?.state === 'held') return 'waiting';
  if (thread.reply?.state === 'sent' && (thread.reply.sentAt ?? '') >= thread.triagedAt) return 'sent';
  return 'open';
}

async function complete(
  store: Store,
  base: Omit<InboxThread, 'owner' | 'ownerSetBy' | 'quarantine' | 'reply' | 'lane'>,
): Promise<InboxThread> {
  const owner = await getThreadOwner(store, base.channelId, base.threadId);
  const q = await latestQuarantine(store, base.channelId, base.threadId);
  const reply = await latestReply(store, base.channelId, base.threadId);
  const thread = {
    ...base,
    owner: owner?.owner ?? 'cardea',
    ownerSetBy: owner?.set_by ?? null,
    quarantine: q ? { id: q.id, state: q.state } : null,
    reply,
  };
  return { ...thread, lane: laneOf(thread) };
}

const fromInbound = (row: InboundRow) => ({
  channelId: row.channel_id,
  threadId: row.thread_id,
  sessionId: row.session_id,
  senderAddress: row.sender_address,
  senderName: row.sender_name,
  subject: row.subject,
  preview: row.preview,
  route: row.route,
  held: row.held === 1,
  verified: row.verified === 1,
  seller: row.seller === 1,
  knownContact: row.known_contact === 1,
  signals: parseArray<FoundSignal>(row.signals_json),
  notes: parseArray<string>(row.notes_json),
  receivedAt: row.received_at,
  triagedAt: row.triaged_at,
  messages: row.messages,
});

// A thread quarantined before the Inbox recorded threads has only its quarantine entry.
const fromQuarantine = (row: QuarantineRow) => ({
  channelId: row.channel_id,
  threadId: row.thread_id,
  sessionId: null,
  senderAddress: row.sender_address,
  senderName: row.sender_name,
  subject: row.subject,
  preview: clip(row.excerpt, INBOUND_PREVIEW_MAX),
  route: 'quarantine_scam' as const,
  held: false,
  verified: false,
  seller: false,
  knownContact: row.known_contact === 1,
  signals: parseArray<FoundSignal>(row.signals_json),
  notes: parseArray<string>(row.notes_json),
  receivedAt: row.quarantined_at,
  triagedAt: row.quarantined_at,
  messages: 1,
});

/** The inbound threads, newest triage first, each with its owner, reply, quarantine and lane. */
export async function listInbox(store: Store, opts: { lane?: InboxLane; limit?: number } = {}): Promise<InboxThread[]> {
  const limit = opts.limit ?? 50;
  const inbound = await store.all<InboundRow>('SELECT * FROM inbound_threads ORDER BY triaged_at DESC LIMIT ?', [
    limit,
  ]);
  const orphans = await store.all<QuarantineRow>(
    `SELECT q.* FROM quarantine q
     WHERE NOT EXISTS (SELECT 1 FROM inbound_threads i WHERE i.channel_id=q.channel_id AND i.thread_id=q.thread_id)
       AND q.id = (SELECT q2.id FROM quarantine q2 WHERE q2.channel_id=q.channel_id AND q2.thread_id=q.thread_id
                   ORDER BY q2.state='quarantined' DESC, q2.quarantined_at DESC, q2.id LIMIT 1)
     ORDER BY q.quarantined_at DESC LIMIT ?`,
    [limit],
  );
  const bases = [...inbound.map(fromInbound), ...orphans.map(fromQuarantine)]
    .sort((a, b) => (a.triagedAt < b.triagedAt ? 1 : a.triagedAt > b.triagedAt ? -1 : 0))
    .slice(0, limit);
  const threads: InboxThread[] = [];
  for (const base of bases) threads.push(await complete(store, base));
  return opts.lane === undefined ? threads : threads.filter((t) => t.lane === opts.lane);
}

/** One inbound thread, or undefined when Cardea has not triaged it and holds no quarantine for it. */
export async function getInboxThread(
  store: Store,
  channelId: string,
  threadId: string,
): Promise<InboxThread | undefined> {
  const row = await store.get<InboundRow>('SELECT * FROM inbound_threads WHERE channel_id=? AND thread_id=?', [
    channelId,
    threadId,
  ]);
  if (row) return complete(store, fromInbound(row));
  const q = await latestQuarantine(store, channelId, threadId);
  return q ? complete(store, fromQuarantine(q)) : undefined;
}

export type QuarantineThreadResult = { ok: true; id: string; created: boolean } | { ok: false; reason: 'not_found' };

/**
 * Quarantines a thread the operator chose on the Inbox page: nothing more is drafted, sent or booked for
 * it, and its waiting draft is dropped. A thread already quarantined keeps its entry. A message the
 * operator released before is quarantined again under the same entry. Only `quarantine.release`, after
 * terminal approval, lets it out.
 */
export async function quarantineThread(
  store: Store,
  channelId: string,
  threadId: string,
  now: Date = new Date(),
): Promise<QuarantineThreadResult> {
  const active = await store.get<{ id: string }>(
    "SELECT id FROM quarantine WHERE channel_id=? AND thread_id=? AND state='quarantined' LIMIT 1",
    [channelId, threadId],
  );
  if (active) return { ok: true, id: active.id, created: false };
  const row = await store.get<InboundRow>('SELECT * FROM inbound_threads WHERE channel_id=? AND thread_id=?', [
    channelId,
    threadId,
  ]);
  if (!row) {
    const released = await latestQuarantine(store, channelId, threadId);
    if (!released) return { ok: false, reason: 'not_found' };
    return requarantine(store, released.id, channelId, threadId, parseArray<string>(released.notes_json), now);
  }
  const notes = [...parseArray<string>(row.notes_json).filter((n) => n !== OPERATOR_QUARANTINE_NOTE)];
  notes.push(OPERATOR_QUARANTINE_NOTE);
  const same = await store.get<{ id: string }>(
    'SELECT id FROM quarantine WHERE channel_id=? AND thread_id=? AND message_id=?',
    [channelId, threadId, row.message_id],
  );
  if (same) return requarantine(store, same.id, channelId, threadId, notes, now);
  const input: TriageInput = {
    channel: { id: channelId, kind: 'message' },
    thread: threadId,
    ...(row.message_id === '' ? {} : { messageId: row.message_id }),
    from: {
      address: row.sender_address,
      ...(row.sender_name === null ? {} : { displayName: row.sender_name }),
    },
    ...(row.subject === null ? {} : { subject: row.subject }),
    body: row.preview,
    receivedAt: row.received_at,
    ...(row.known_contact === 1 ? { contact: { level: 'known' } } : {}),
  };
  const { id, created } = await quarantineMessage(
    store,
    input,
    { signals: parseArray<FoundSignal>(row.signals_json), notes },
    now,
  );
  return { ok: true, id, created };
}

async function requarantine(
  store: Store,
  id: string,
  channelId: string,
  threadId: string,
  notes: string[],
  now: Date,
): Promise<QuarantineThreadResult> {
  const at = now.toISOString();
  const withNote = notes.includes(OPERATOR_QUARANTINE_NOTE) ? notes : [...notes, OPERATOR_QUARANTINE_NOTE];
  const salt = await ensureContactSalt(store);
  await store.transaction(async (tx) => {
    await tx.run(
      "UPDATE quarantine SET state='quarantined', quarantined_at=?, released_at=NULL, released_by=NULL, notes_json=? WHERE id=?",
      [at, JSON.stringify(withNote), id],
    );
    await dropForQuarantine(tx, salt, channelId, threadId, at);
  });
  return { ok: true, id, created: false };
}

/** One earlier thread from the same sender, for the pre-call cheatsheet (PANT-2946). */
export interface EarlierThread {
  receivedAt: string;
  route: TriageRoute;
  subject: string | null;
}

/**
 * The sender's other threads, newest first, leaving out the one given. The address is compared without
 * regard to case. Only the route, subject and date are returned: the cheatsheet shows no older bodies.
 */
export async function earlierThreadsFrom(
  store: Store,
  address: string,
  except: { channelId: string; threadId: string },
  limit = 5,
): Promise<EarlierThread[]> {
  if (address.trim() === '') return [];
  const rows = await store.all<{ received_at: string; route: TriageRoute; subject: string | null }>(
    `SELECT received_at, route, subject FROM inbound_threads
     WHERE lower(sender_address) = lower(?) AND NOT (channel_id = ? AND thread_id = ?)
     ORDER BY received_at DESC LIMIT ?`,
    [address, except.channelId, except.threadId, limit],
  );
  return rows.map((row) => ({ receivedAt: row.received_at, route: row.route, subject: row.subject }));
}
