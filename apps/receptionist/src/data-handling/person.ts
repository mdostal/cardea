// Finding one person in a receptionist's own file and in its memory adapter (plan section 4.11). A
// contact id is derived from the address, so calls are found by id; a person node is found by its keys
// and then gives every other number stored for that person.
import type { ExportRecord, KnowledgeNode, MemoryCapability } from '@cardea/conversation';
import { contactIdFor } from '../knowledge/contact-id.js';
import { aliasesOf, removeForContact } from '../knowledge/contact-links.js';
import { deleteMeetings, organisedBy } from '../meetings/store.js';
import { addressIds } from '../outgoing/record.js';
import type { Store } from '../store/sqlite.js';
import { auditIds, countMessages, forgetMessages, messagesOf } from './messages.js';
import { DataHandlingRefusal, type PersonCounts, type PersonRef } from './types.js';
import { holdsWholeAddress } from './whole-address.js';

/** Everything that names one person: contact ids, and node ids in the memory adapter and in this file. */
export interface FoundPerson {
  contactIds: string[];
  /** Nodes of the selected memory adapter's graph. */
  nodeIds: string[];
  /** Nodes of this receptionist's own graph tables, with the notes that are about this person alone. */
  localNodeIds: string[];
  /**
   * Addresses whose meetings are erased too. Filled only when the operator named the person by email:
   * an address somebody else's number led to, or one the retention sweep found, erases no meeting.
   */
  organisers: string[];
  /** The mail addresses and numbers on their cards, as they are written there. Never kept with an unfinished erase. */
  addresses?: string[];
}

/** One person node as the sweep and the erase read it. */
export interface PersonNode {
  node: KnowledgeNode;
  contactIds: string[];
  emails: string[];
  phones: string[];
}

const IN = (param = '?') => `(select value from json_each(${param}))`;
const list = (values: Iterable<string>): string => JSON.stringify([...new Set(values)]);

/** Every person node of `memory` with the contact ids its numbers give, and when each contact was last written about. */
export async function readPeople(
  memory: MemoryCapability,
  salt: string,
): Promise<{ people: PersonNode[]; lastInteraction: Map<string, string> } | undefined> {
  if (memory.export === undefined || !memory.features().export) return undefined;
  const people = new Map<string, PersonNode>();
  const keys: Extract<ExportRecord, { type: 'key' }>[] = [];
  const lastInteraction = new Map<string, string>();
  for await (const record of memory.export()) {
    if (record.type === 'key') keys.push(record);
    if (record.type !== 'node') continue;
    const { node } = record;
    if (node.kind === 'person') {
      people.set(node.id, {
        node,
        contactIds: node.contactId === undefined ? [] : [node.contactId],
        emails: [],
        phones: [],
      });
    } else if (node.kind === 'interaction' && node.contactId !== undefined) {
      const at = typeof node.props.endedAt === 'string' ? node.props.endedAt : node.updated_at;
      if (at > (lastInteraction.get(node.contactId) ?? '')) lastInteraction.set(node.contactId, at);
    }
  }
  for (const key of keys) {
    const person = people.get(key.nodeId);
    if (person === undefined) continue;
    if (key.kind === 'email') person.emails.push(key.value);
    if (key.kind !== 'phone') continue;
    person.phones.push(key.value);
    person.contactIds.push(contactIdFor(salt, 'phone', key.value));
  }
  return { people: [...people.values()], lastInteraction };
}

async function localNodes(db: Store, contactIds: Iterable<string>, nodeIds: Iterable<string>): Promise<string[]> {
  const contacts = list(contactIds);
  const direct = await db.all<{ id: string }>(
    `select id from kg_nodes where contact_id in ${IN()} or id in ${IN()}
     union select node_id from kg_node_keys where contact_id in ${IN()}`,
    [contacts, list(nodeIds), contacts],
  );
  const ids = list(direct.map((row) => row.id));
  // A note or an interaction about this person and nobody else is about them too.
  const about = await db.all<{ id: string }>(
    `select distinct n.id from kg_edges e join kg_nodes n on n.id = e.from_id
     where e.rel = 'about' and e.to_id in ${IN()} and n.kind in ('note', 'interaction')
       and not exists (select 1 from kg_edges o where o.from_id = n.id and o.rel = 'about' and o.to_id not in ${IN()})`,
    [ids, ids],
  );
  return [...new Set([...direct, ...about].map((row) => row.id))];
}

/** Finds the person `ref` names. Every number stored for that person is included, so every call is found. */
export async function findPerson(
  db: Store,
  deps: { adapterId: string; memory: MemoryCapability; salt: string; ownGraph: boolean },
  ref: PersonRef,
): Promise<FoundPerson> {
  const { memory, salt } = deps;
  const contactIds = new Set<string>();
  const nodeIds = new Set<string>();
  const graph = memory.features().graph ? memory.graph?.('operator') : undefined;

  if (ref.contact !== undefined) contactIds.add(ref.contact);
  for (const kind of ['phone', 'email'] as const) {
    const value = ref[kind];
    if (value === undefined) continue;
    contactIds.add(contactIdFor(salt, kind, value));
    if (graph !== undefined) {
      for (const node of await graph.lookup(kind, value)) if (node.kind === 'person') nodeIds.add(node.id);
    } else if (kind === 'email') {
      throw new DataHandlingRefusal(
        `${deps.adapterId} keeps no contacts, so a person cannot be found by email. Nothing was changed. Name the person by phone number.`,
      );
    }
  }

  // Only the nodes this person was found by give further numbers: a number two people share does not
  // lead on to the other person's other numbers.
  const read = await readPeople(memory, salt);
  const matched = (read?.people ?? []).filter(
    ({ node, contactIds: ids }) => nodeIds.has(node.id) || ids.some((id) => contactIds.has(id)),
  );
  for (const person of matched) {
    nodeIds.add(person.node.id);
    for (const id of person.contactIds) contactIds.add(id);
  }
  // A mail conversation is kept under the address's own id, a contact card under another one (D58).
  for (const email of [ref.email, ...matched.flatMap((person) => person.emails)])
    for (const id of addressIds(salt, { email: email ?? null })) contactIds.add(id);
  // The chat accounts linked to this person are this person, with whatever they wrote before the link.
  for (const id of await aliasesOf(db, contactIds)) contactIds.add(id);
  // Pre-migration contact ids mapped to or from this person's ids are this person too (S8.05).
  const hasOldIds = await db.get(
    "select 1 as found from sqlite_master where type = 'table' and name = 'old_contact_ids'",
  );
  if (hasOldIds !== undefined && contactIds.size > 0) {
    const current = list(contactIds);
    const mapped = await db.all<{ old_contact_id: string; new_contact_id: string }>(
      `select old_contact_id, new_contact_id from old_contact_ids where new_contact_id in ${IN()} or old_contact_id in ${IN()}`,
      [current, current],
    );
    for (const row of mapped) {
      contactIds.add(row.old_contact_id);
      contactIds.add(row.new_contact_id);
    }
  }
  const organisers = ref.email === undefined ? [] : [ref.email, ...matched.flatMap((person) => person.emails)];
  return {
    contactIds: [...contactIds],
    nodeIds: [...nodeIds],
    organisers: [...new Set(organisers)],
    addresses: [...new Set(matched.flatMap((person) => [...person.emails, ...person.phones]))],
    localNodeIds: await localNodes(db, contactIds, deps.ownGraph ? nodeIds : []),
  };
}

/** The calls of these contacts, with the provider's recording ids of each. */
export async function callsOf(
  db: Store,
  contactIds: readonly string[],
): Promise<{ id: string; channelId: string; recordingIds: string[] }[]> {
  const rows = await db.all<RecordedCallRow>(
    `select id, channel_id, audio_recording_id, more_audio_recording_ids from calls where contact_id in ${IN()}`,
    [list(contactIds)],
  );
  return rows.map(toRecordedCall);
}

export interface RecordedCallRow {
  id: string;
  channel_id: string;
  audio_recording_id: string | null;
  more_audio_recording_ids: string | null;
}

export function toRecordedCall(row: RecordedCallRow): { id: string; channelId: string; recordingIds: string[] } {
  let more: unknown = [];
  try {
    more = JSON.parse(row.more_audio_recording_ids ?? '[]');
  } catch {
    // Not a list this build wrote: the first id is still known.
  }
  const ids = [row.audio_recording_id, ...(Array.isArray(more) ? more : [])];
  return {
    id: row.id,
    channelId: row.channel_id,
    recordingIds: ids.filter((id): id is string => typeof id === 'string' && id !== ''),
  };
}

/** The message ids of a person: their own, and those taken on their calls. */
async function messageIds(db: Store, contactIds: string, callIds: string): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    `select id from messages where contact_id in ${IN()} or call_id in ${IN()}`,
    [contactIds, callIds],
  );
  return rows.map((row) => row.id);
}

/**
 * The meeting lines of a person named by email (PANT-3069): the contact review rows whose email is one of
 * theirs, every chat line and transcript turn in those meetings written by the authors those rows came from
 * (compared as extraction groups them), and any line anywhere that holds one of the addresses whole. With the lines gone a later extraction cannot
 * propose the person again; the outbox follows the review rows (`forgetGoneMeetingPeople`).
 */
async function meetingLinesOf(
  db: Store,
  emails: readonly string[],
  ownCallIds: string,
  goneMeetings: readonly string[],
): Promise<{ contacts: string[]; chat: string[]; turns: string[] }> {
  if (emails.length === 0) return { contacts: [], chat: [], turns: [] };
  const addresses = list(emails.map((email) => email.toLowerCase()));
  // The meetings the person organised go whole; what is in them is not counted twice.
  const gone = list(goneMeetings);
  const rows = await db.all<{ id: string; meeting_id: string; evidence: string }>(
    `select id, meeting_id, evidence from meeting_contacts where meeting_id not in ${IN()}
       and exists (select 1 from json_each(evidence) e
         where e.value ->> 'field' = 'email' and lower(e.value ->> 'value') in ${IN()})`,
    [gone, addresses],
  );
  const cited = new Set(
    rows.flatMap((row) =>
      (JSON.parse(row.evidence) as { source: string; message: string }[])
        .filter((e) => e.source === 'chat' || e.source === 'transcript')
        .map((e) => e.message),
    ),
  );
  const lowered = emails.map((email) => email.toLowerCase());
  const holdsAddress = (text: string) => lowered.some((address) => holdsWholeAddress(text, address));
  // Candidates only: authors and addresses are compared below the way extraction compares them.
  const meetings = list(rows.map((row) => row.meeting_id));
  const chatRows = await db.all<{ id: string; meeting_id: string; author: string; text: string }>(
    `select id, meeting_id, author, text from meeting_chat where meeting_id not in ${IN()} and (
       meeting_id in ${IN()} or exists (select 1 from json_each(?) m where instr(lower(text), m.value) > 0))`,
    [gone, meetings, addresses],
  );
  const turnRows = await db.all<{ id: string; meeting_id: string; author: string | null; text: string }>(
    `select call_id || ':' || idx as id, calls.meeting_id, speaker as author, text
     from call_turns join calls on calls.id = call_id
     where calls.meeting_id is not null and calls.meeting_id not in ${IN()} and call_id not in ${IN()} and (
       calls.meeting_id in ${IN()} or exists (select 1 from json_each(?) m where instr(lower(text), m.value) > 0))`,
    [gone, ownCallIds, meetings, addresses],
  );
  // An author counts in the meeting their row came from only: a display name is not a person elsewhere.
  const authorKey = (meetingId: string, author: string) => JSON.stringify([meetingId, author.trim().toLowerCase()]);
  const authors = new Set(
    [...chatRows, ...turnRows]
      .filter((row) => cited.has(row.id) && row.author !== null)
      .map((row) => authorKey(row.meeting_id, row.author ?? '')),
  );
  const theirs = (row: { meeting_id: string; author: string | null; text: string }) =>
    (row.author !== null && authors.has(authorKey(row.meeting_id, row.author))) || holdsAddress(row.text);
  const chat = chatRows.filter(theirs);
  const turns = turnRows.filter(theirs);
  return { contacts: rows.map((row) => row.id), chat: chat.map((row) => row.id), turns: turns.map((row) => row.id) };
}

const countOf = async (db: Store, sql: string, params: unknown[]): Promise<number> =>
  Number((await db.get<{ n: number }>(`select count(*) as n from ${sql}`, params))?.n ?? 0);

/** The stored rows of a person, counted. `people` is counted in the memory adapter's graph. */
export async function countPerson(db: Store, salt: string, found: FoundPerson): Promise<PersonCounts> {
  const contacts = list(found.contactIds);
  const calls = await callsOf(db, found.contactIds);
  const callIds = list(calls.map((call) => call.id));
  const messages = await messageIds(db, contacts, callIds);
  const meetings = await organisedBy(db, found.organisers);
  const lines = await meetingLinesOf(db, found.organisers, callIds, meetings);
  const written = await messagesOf(db, salt, found.contactIds, JSON.parse(callIds) as string[]);
  const subjects = list([
    ...calls.map((call) => call.id),
    ...messages,
    ...found.contactIds,
    ...found.localNodeIds,
    ...found.nodeIds,
    ...meetings,
    ...auditIds(written),
  ]);
  return {
    people: found.nodeIds.length,
    knowledge: new Set([...found.localNodeIds, ...found.nodeIds]).size,
    memory: await countOf(db, REMEMBERED, [contacts]),
    calls: calls.length,
    turns: (await countOf(db, `call_turns where call_id in ${IN()}`, [callIds])) + lines.turns.length,
    events: await countOf(db, `call_events where call_id in ${IN()}`, [callIds]),
    messages: messages.length + lines.chat.length + countMessages(written),
    recordings: calls.reduce((n, call) => n + call.recordingIds.length, 0),
    meetings: meetings.length,
    audit: await countOf(
      db,
      `audit_log where subject_id in ${IN()} or session_id in ${IN()} or contact_id in ${IN()}`,
      [subjects, subjects, contacts],
    ),
  };
}

/** Adapter records whose key names one of the contacts. A contact id is a hash, so it is never part of another key. */
const REMEMBERED = `adapter_kv where exists (select 1 from json_each(?) c where instr(adapter_kv.key, c.value) > 0)`;

/** The remembered records of a person: the key as it was written, and the stored value. */
export async function rememberedOf(
  db: Store,
  contactIds: readonly string[],
): Promise<{ contactId: string; key: string; record: Record<string, unknown> }[]> {
  const rows = await db.all<{ key: string; value: string }>(`select key, value from ${REMEMBERED} order by key`, [
    list(contactIds),
  ]);
  const out: { contactId: string; key: string; record: Record<string, unknown> }[] = [];
  for (const row of rows) {
    const at = row.key.indexOf('/e:[');
    if (at < 0) continue;
    try {
      const [contactId, key] = JSON.parse(row.key.slice(at + 3)) as [string, string];
      const record = JSON.parse(row.value) as Record<string, unknown>;
      if (contactIds.includes(contactId)) out.push({ contactId, key, record });
    } catch {
      // Not a record this build can read; there is nothing to show of it.
    }
  }
  return out;
}

/** Deletes every row of a person from one receptionist's file, inside the caller's transaction. */
export async function deletePerson(
  tx: Store,
  salt: string,
  found: FoundPerson,
  unproject: (tx: Store, nodeId: string) => Promise<unknown>,
): Promise<Omit<PersonCounts, 'recordings' | 'people'>> {
  const { turns, events, calls } = await countPerson(tx, salt, found);
  const contacts = list(found.contactIds);
  const callIds = list((await callsOf(tx, found.contactIds)).map((call) => call.id));
  const messages = await messageIds(tx, contacts, callIds);
  const meetings = await organisedBy(tx, found.organisers);
  const lines = await meetingLinesOf(tx, found.organisers, callIds, meetings);
  const written = await messagesOf(tx, salt, found.contactIds, JSON.parse(callIds) as string[]);
  const subjects = list([
    ...(JSON.parse(callIds) as string[]),
    ...messages,
    ...found.contactIds,
    ...found.localNodeIds,
    ...found.nodeIds,
    ...meetings,
    ...auditIds(written),
  ]);
  const audit = await tx.run(
    `delete from audit_log where subject_id in ${IN()} or session_id in ${IN()} or contact_id in ${IN()}`,
    [subjects, subjects, contacts],
  );
  // The meeting service still has their words: nothing is fetched afterwards for a meeting they are taken out of (PANT-4312).
  await tx.run(
    `update meeting_transcripts set stopped = 1 where meeting_id in (
       select meeting_id from calls where id in ${IN()}
       union select calls.meeting_id from call_turns join calls on calls.id = call_id where call_id || ':' || idx in ${IN()}
       union select meeting_id from meeting_chat where id in ${IN()}
       union select meeting_id from meeting_contacts where id in ${IN()})`,
    [callIds, list(lines.turns), list(lines.chat), list(lines.contacts)],
  );
  await tx.run(`delete from messages where id in ${IN()}`, [list(messages)]);
  await forgetMessages(tx, salt, found.contactIds, JSON.parse(callIds) as string[], written);
  // The greeting they heard last and the assistant they met (PANT-3657).
  await tx.run(`delete from greeting_picks where contact_id in ${IN()}`, [contacts]);
  await tx.run(`delete from assistant_picks where contact_id in ${IN()}`, [contacts]);
  await tx.run(
    `delete from intake_interviews where exists
       (select 1 from json_each(intake_interviews.contact_ids) c where c.value in ${IN()})`,
    [contacts],
  );
  await tx.run(`delete from call_events where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from call_turns where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from card_updates where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from call_action_items where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from call_notes where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from call_research where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from conversation_index where call_id in ${IN()}`, [callIds]);
  await tx.run(`delete from conversation_vectors where contact_id in ${IN()} or call_id in ${IN()}`, [
    contacts,
    callIds,
  ]);
  // The operator's own notes on the screen of a call with them (s24-own-notes); their meetings take the rest.
  await tx.run(
    `delete from screen_notes where meeting_id in (select meeting_id from calls where id in ${IN()})
       or meeting_id in ${IN()}`,
    [callIds, list(meetings)],
  );
  await tx.run(`delete from calls where id in ${IN()}`, [callIds]);
  // The words of a meeting that is still running (PANT-4247); its lines go with the row.
  await tx.run(`delete from meeting_live where contact_id in ${IN()}`, [contacts]);
  await deleteMeetings(tx, meetings);
  // The person's contact review rows in meetings that stay, and the lines a later extraction would read.
  const chat = list(lines.chat);
  await tx.run(
    `delete from meeting_contacts where id in ${IN()} or exists (select 1 from json_each(evidence) e
       where e.value ->> 'source' = 'chat' and e.value ->> 'message' in ${IN()})`,
    [list(lines.contacts), chat],
  );
  await tx.run(`delete from meeting_chat where id in ${IN()}`, [chat]);
  // `forget_meeting_contact` takes the review rows that quote a deleted turn.
  await tx.run(`delete from call_turns where call_id || ':' || idx in ${IN()}`, [list(lines.turns)]);
  for (const id of found.contactIds) await removeForContact(tx, id);
  const hasOldIds = await tx.get(
    "select 1 as found from sqlite_master where type = 'table' and name = 'old_contact_ids'",
  );
  if (hasOldIds !== undefined) {
    await tx.run(`delete from old_contact_ids where old_contact_id in ${IN()} or new_contact_id in ${IN()}`, [
      contacts,
      contacts,
    ]);
  }

  let knowledge = 0;
  const nodes = list(found.localNodeIds);
  for (const id of found.localNodeIds) await unproject(tx, id);
  knowledge += (await tx.run(`delete from kg_nodes where id in ${IN()}`, [nodes])).changes;
  await tx.run(`delete from kg_node_keys where node_id in ${IN()} or contact_id in ${IN()}`, [nodes, contacts]);
  await tx.run(`delete from kg_edges where from_id in ${IN()} or to_id in ${IN()}`, [nodes, nodes]);
  await tx.run(`delete from kg_fts where node_id in ${IN()}`, [nodes]);
  // Merges the index into one segment, so no deleted word stays in an older one.
  await tx.run("insert into kg_fts(kg_fts) values('optimize')");
  await tx.run(`delete from memory_conversations where contact_id in ${IN()}`, [contacts]);
  await tx.run(`delete from memory_conversations_fts where contact_id in ${IN()}`, [contacts]);
  await tx.run("insert into memory_conversations_fts(memory_conversations_fts) values('optimize')");

  const memory = (await tx.run(`delete from ${REMEMBERED}`, [contacts])).changes;
  return {
    knowledge,
    memory,
    calls,
    turns,
    events,
    messages: messages.length + lines.chat.length + countMessages(written),
    meetings: meetings.length,
    audit: audit.changes,
  };
}
