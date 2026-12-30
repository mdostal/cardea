// Erasing one person (plan section 4.9). Order: the selected memory adapter first, because an external
// system is not in Cardea's transaction; then the recordings; then everything in the receptionist's own
// file in one transaction, with the audit rows about the person replaced by one row of counts. What was
// found is kept in `meta` until that transaction, so a run that stopped half way is finished by the next
// one, even when the person's node, and with it their other numbers, is already gone.
import type { MemoryCapability } from '@cardea/conversation';
import { scrubIndex } from '../calls/find-index.js';
import { forgetGoneMeetingPeople } from '../contacts-outbox/meeting-forget.js';
import { aliasesOf } from '../knowledge/contact-links.js';
import { unprojectNode } from '../knowledge/projection.js';
import { CONTACT_ERASED, writeAudit } from '../log/audit.js';
import type { InstallMemoryStore } from '../store/install-memory-store.js';
import { openReceptionistFile, type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import { clearWriteAheadLog, type Store } from '../store/sqlite.js';
import { countMessages, forgetMessages, messagesOf } from './messages.js';
import { ERASE_PENDING_KEY } from './pending.js';
import { callsOf, countPerson, deletePerson, type FoundPerson, findPerson } from './person.js';
import { type ErasersByChannel, eraseRecording } from './recordings.js';
import {
  type DataHandlingBy,
  DataHandlingRefusal,
  type ForgetResult,
  type PersonCounts,
  type PersonRef,
} from './types.js';

const PENDING_KEY = ERASE_PENDING_KEY;

/** One receptionist's stored data, as these functions need it. */
export interface DataScope {
  db: Store;
  receptionistId: string;
  /** The receptionist's own directory. */
  dir: string;
  adapterId: string;
  memory: MemoryCapability;
  /** True when the adapter keeps its graph in this receptionist's own file. */
  ownGraph: boolean;
  salt: string;
  erasers: ErasersByChannel;
  now(): Date;
}

export const NOTES = Object.freeze({
  backups:
    'Backups made earlier still hold this person. Delete those backups, or erase the person again after a restore.',
  live: 'A call that is in progress is stored when it ends. If this person is on a call now, run the command again afterwards.',
  logs: "The carrier's own call logs are not Cardea's to erase.",
  held: 'Some recordings are held by the provider and were not erased. Delete them in its console, by the ids listed.',
  mailbox:
    'A draft that waited in the mailbox itself is still there. Cardea does not send it any more; delete it in the mailbox.',
  waiting: (n: number) =>
    `${n} change(s) that waited for an approval named this person and were dropped. Ask for them again without the person.`,
  elsewhere: (slugs: readonly string[]) =>
    `The messages kept by ${slugs.join(', ')} could not be opened and may still name this person. Run cardea doctor, then this command again.`,
  busy: 'The database was in use, so deleted text may stay in its write-ahead log until the next checkpoint. Run the command again to clear it.',
});

/** Refuses, before anything is changed, when the memory adapter cannot erase one person. */
export function assertCanErase(scope: Pick<DataScope, 'adapterId' | 'memory'>): void {
  if (scope.memory.features().erase && scope.memory.forget !== undefined) return;
  throw new DataHandlingRefusal(
    `${scope.adapterId} cannot erase one person, so nothing was changed. Erase the person in the system ${scope.adapterId} stores to, then choose a memory adapter that can erase (memory.builtin can) and run the command again for what Cardea stores itself.`,
  );
}

type PendingPerson = Omit<FoundPerson, 'organisers'> &
  Partial<Pick<FoundPerson, 'organisers'>> & {
    /** Set when the operator asked for it, with the person's addresses: what the install's own file holds goes too. */
    readonly asked?: readonly string[];
  };

/** What only an erase the operator asked for has; the retention sweep has none of it. */
interface Asked {
  readonly addresses: readonly string[];
  readonly elsewhere: { waiting: number; failed: readonly string[]; inMailbox: boolean };
  /** The approval that is being carried out, which must outlive what it does. */
  readonly approvalId?: string | undefined;
}

async function readPending(db: Store): Promise<PendingPerson | undefined> {
  const row = await db.get<{ value: string }>('select value from meta where key = ?', [PENDING_KEY]);
  return row === undefined ? undefined : (JSON.parse(row.value) as PendingPerson);
}

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];

/** The person with whatever an interrupted erase left to finish. */
async function withPending(db: Store, found: FoundPerson): Promise<FoundPerson> {
  const pending = await readPending(db);
  if (pending === undefined) return found;
  return {
    contactIds: union(pending.contactIds, found.contactIds),
    nodeIds: union(pending.nodeIds, found.nodeIds),
    localNodeIds: union(pending.localNodeIds, found.localNodeIds),
    // Absent in what an older version left behind.
    organisers: union(pending.organisers ?? [], found.organisers),
  };
}

/** What erasing `person` would delete. Refuses for the same reasons as the erase itself. */
export async function countForErase(scope: DataScope, person: PersonRef): Promise<PersonCounts> {
  assertCanErase(scope);
  const found = await withPending(scope.db, await findPerson(scope.db, scope, person));
  const counts = await countPerson(scope.db, scope.salt, found);
  for (const slug of await otherReceptionists(scope.db)) {
    try {
      counts.messages += await readReceptionistFile(installHome(scope.db), slug, async (db) =>
        countMessages(await messagesOf(db, scope.salt, await idsIn(db, found.contactIds), [])),
      );
    } catch {
      // The erase says which one it could not open.
    }
  }
  return counts;
}

/** The other receptionists of the install that have a file: their messages with this person go too. */
async function otherReceptionists(db: Store): Promise<Slug[]> {
  const { install, receptionistId } = db as Partial<ReceptionistStore>;
  if (install === undefined) return [];
  return (await install.listReceptionists())
    .filter((row) => row.id !== receptionistId && row.state !== 'removing')
    .map((row) => row.slug);
}

const installHome = (db: Store): HomePath =>
  (db as ReceptionistStore & { install: NonNullable<ReceptionistStore['install']> }).install.home;

/** The person's ids in another file: the accounts linked to them there are theirs too. */
const idsIn = async (db: Store, contactIds: readonly string[]): Promise<string[]> =>
  union(contactIds, [...(await aliasesOf(db, contactIds))]);

/**
 * The person's messages in every other receptionist's file (s46-gate). Calls and contacts stay with the receptionist
 * they belong to, as its own knowledge does; who was written to is one thing for the whole install.
 */
async function forgetElsewhere(
  scope: DataScope,
  contactIds: readonly string[],
  addresses: readonly string[],
  approvalId?: string,
): Promise<{ messages: number; waiting: number; failed: string[]; inMailbox: boolean }> {
  const done = { messages: 0, waiting: 0, failed: [] as string[], inMailbox: false };
  for (const slug of await otherReceptionists(scope.db)) {
    try {
      const file = await openReceptionistFile(installHome(scope.db), slug);
      try {
        const ids = await idsIn(file.store, contactIds);
        const found = await messagesOf(file.store, scope.salt, ids, []);
        done.waiting +=
          (await file.store.install?.forgetPerson({
            slug,
            salt: scope.salt,
            contactIds: ids,
            addresses: union(addresses, found.addresses),
            replyIds: found.replyIds,
            rated: found.rated,
            approvalId,
          })) ?? 0;
        await file.store.transaction((tx) => forgetMessages(tx, scope.salt, ids, [], found));
        done.messages += countMessages(found);
        done.inMailbox ||= found.inMailbox;
        await clearWriteAheadLog(file.store);
      } finally {
        await file.close();
      }
    } catch {
      done.failed.push(slug);
    }
  }
  return done;
}

/** Erases one person everywhere Cardea stores them. */
export async function erasePerson(
  scope: DataScope,
  person: PersonRef,
  by: DataHandlingBy,
  approvalId?: string,
): Promise<ForgetResult> {
  assertCanErase(scope);
  const found = await findPerson(scope.db, scope, person);
  // Whichever address the operator gave, the other ones on the card name the person as well.
  const given = [person.email, person.phone].filter((address) => address !== undefined);
  const addresses = union(given, found.addresses ?? []);
  // First, while this file still says which other addresses are theirs.
  const { contactIds } = await withPending(scope.db, found);
  const elsewhere = await forgetElsewhere(scope, contactIds, addresses, approvalId);
  const result = await eraseFound(scope, found, by, { addresses, elsewhere, approvalId });
  // Their words cannot be found any more; this takes the last pieces of them out of the index's pages.
  await scrubIndex(scope.db);
  await clearWriteAheadLog(scope.db);
  return {
    ...result,
    found: result.found || elsewhere.messages > 0,
    erased: { ...result.erased, messages: result.erased.messages + elsewhere.messages },
  };
}

/** Finishes an erase the operator asked for that stopped half way, before a sweep takes up its place in `meta`. */
export async function finishAsked(scope: DataScope, by: DataHandlingBy): Promise<void> {
  const addresses = (await readPending(scope.db))?.asked;
  if (addresses === undefined) return;
  const nobody = { contactIds: [], nodeIds: [], localNodeIds: [], organisers: [] };
  await eraseFound(scope, nobody, by, { addresses, elsewhere: { waiting: 0, failed: [], inMailbox: false } });
}

/**
 * The erase itself, for a person already found (the command and the retention sweep). Without `asked` the install's own
 * file is left alone: that a person was idle with one receptionist says nothing about the shared desk, a send of
 * another receptionist or a change that waits for a yes, and nobody would read a note about it.
 */
export async function eraseFound(
  scope: DataScope,
  person: FoundPerson,
  by: DataHandlingBy,
  asked?: Asked,
): Promise<ForgetResult> {
  const { db, memory, adapterId, salt } = scope;
  const found = await withPending(db, person);
  const addresses = asked && union((await readPending(db))?.asked ?? [], asked.addresses);
  const before = await countPerson(db, salt, found);
  await db.run('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', [
    PENDING_KEY,
    JSON.stringify({ ...found, ...(addresses === undefined ? {} : { asked: addresses }) }),
  ]);

  const remembered = { knowledge: 0, memory: 0 };
  for (const contactId of found.contactIds) {
    const report = await memory.forget?.(contactId);
    remembered.knowledge += report?.nodesRemoved ?? 0;
    remembered.memory += report?.recordsRemoved ?? 0;
  }
  const installMemory = (db as Store & { installMemory?: InstallMemoryStore }).installMemory;
  if (installMemory !== undefined && found.contactIds.length > 0) {
    const erasedInstall = await installMemory.forgetContacts(found.contactIds);
    remembered.memory += erasedInstall.recordsRemoved;
  }
  // A person known by email alone has no contact id in the graph: their node is removed by its own id.
  const graph = memory.features().graph ? memory.graph?.('operator') : undefined;
  for (const id of found.nodeIds) if (await graph?.removeNode(id)) remembered.knowledge++;

  const recordings = { deleted: 0, held: 0 };
  const heldRecordingIds: string[] = [];
  for (const call of await callsOf(db, found.contactIds)) {
    for (const recordingId of call.recordingIds) {
      const outcome = await eraseRecording(scope, call, recordingId);
      recordings[outcome]++;
      if (outcome === 'held') heldRecordingIds.push(recordingId);
    }
  }

  // Before their rows here go: these say what in the install's own file is about them.
  const calls = await callsOf(db, found.contactIds);
  const written = await messagesOf(
    db,
    salt,
    found.contactIds,
    calls.map((call) => call.id),
  );
  const { install, slug } = db as Partial<ReceptionistStore>;
  const here =
    asked === undefined
      ? 0
      : ((await install?.forgetPerson({
          slug: slug ?? '',
          salt,
          contactIds: found.contactIds,
          addresses: union(union(addresses ?? [], found.organisers), written.addresses),
          replyIds: written.replyIds,
          rated: written.rated,
          approvalId: asked.approvalId,
        })) ?? 0);
  const waiting = here + (asked?.elsewhere.waiting ?? 0);
  const failed = asked?.elsewhere.failed ?? [];

  const erased = await db.transaction(async (tx) => {
    const deleted = await deletePerson(tx, salt, found, unprojectNode);
    await tx.run('delete from meta where key = ?', [PENDING_KEY]);
    const counts = {
      ...deleted,
      people: before.people,
      knowledge: remembered.knowledge + deleted.knowledge,
      memory: remembered.memory + deleted.memory,
    };
    if (Object.values(counts).some((n) => n > 0)) {
      await writeAudit(tx, {
        kind: CONTACT_ERASED,
        receptionistId: scope.receptionistId,
        at: scope.now().toISOString(),
        ...by,
        counts: { ...counts, recordings_deleted: recordings.deleted, recordings_held: recordings.held },
      });
    }
    return counts;
  });
  // The meetings the person organised took their review rows with them; their proposals follow.
  await forgetGoneMeetingPeople(db as Store & { installMemory?: Store }, scope.receptionistId, scope.salt);
  const cleared = await clearWriteAheadLog(db);

  return {
    found: Object.values(erased).some((n) => n > 0),
    adapter: adapterId,
    erased,
    recordings,
    heldRecordingIds,
    notes: [
      NOTES.backups,
      NOTES.live,
      ...(heldRecordingIds.length > 0 ? [NOTES.held] : []),
      NOTES.logs,
      ...(written.inMailbox || asked?.elsewhere.inMailbox ? [NOTES.mailbox] : []),
      ...(waiting > 0 ? [NOTES.waiting(waiting)] : []),
      ...(failed.length > 0 ? [NOTES.elsewhere(failed)] : []),
      ...(cleared ? [] : [NOTES.busy]),
    ],
  };
}
