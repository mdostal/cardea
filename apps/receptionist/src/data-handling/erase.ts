// Erasing one person (plan section 4.9). Order: the selected memory adapter first, because an external
// system is not in Cardea's transaction; then the recordings; then everything in the receptionist's own
// file in one transaction, with the audit rows about the person replaced by one row of counts. What was
// found is kept in `meta` until that transaction, so a run that stopped half way is finished by the next
// one, even when the person's node, and with it their other numbers, is already gone.
import type { MemoryCapability } from '@cardea/conversation';
import { scrubIndex } from '../calls/find-index.js';
import { forgetGoneMeetingPeople } from '../contacts-outbox/meeting-forget.js';
import { unprojectNode } from '../knowledge/projection.js';
import { CONTACT_ERASED, writeAudit } from '../log/audit.js';
import type { InstallMemoryStore } from '../store/install-memory-store.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { clearWriteAheadLog, type Store } from '../store/sqlite.js';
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
  busy: 'The database was in use, so deleted text may stay in its write-ahead log until the next checkpoint. Run the command again to clear it.',
});

/** Refuses, before anything is changed, when the memory adapter cannot erase one person. */
export function assertCanErase(scope: Pick<DataScope, 'adapterId' | 'memory'>): void {
  if (scope.memory.features().erase && scope.memory.forget !== undefined) return;
  throw new DataHandlingRefusal(
    `${scope.adapterId} cannot erase one person, so nothing was changed. Erase the person in the system ${scope.adapterId} stores to, then choose a memory adapter that can erase (memory.builtin can) and run the command again for what Cardea stores itself.`,
  );
}

type PendingPerson = Omit<FoundPerson, 'organisers'> & Partial<Pick<FoundPerson, 'organisers'>>;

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
  return countPerson(scope.db, await withPending(scope.db, await findPerson(scope.db, scope, person)));
}

/** Erases one person everywhere Cardea stores them. */
export async function erasePerson(scope: DataScope, person: PersonRef, by: DataHandlingBy): Promise<ForgetResult> {
  assertCanErase(scope);
  const found = await findPerson(scope.db, scope, person);
  const result = await eraseFound(scope, found, by);
  // Their words cannot be found any more; this takes the last pieces of them out of the index's pages.
  await scrubIndex(scope.db);
  await clearWriteAheadLog(scope.db);
  return result;
}

/** The erase itself, for a person already found (the command and the retention sweep). */
export async function eraseFound(scope: DataScope, person: FoundPerson, by: DataHandlingBy): Promise<ForgetResult> {
  const { db, memory, adapterId } = scope;
  const found = await withPending(db, person);
  const before = await countPerson(db, found);
  await db.run('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value', [
    PENDING_KEY,
    JSON.stringify(found),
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

  const erased = await db.transaction(async (tx) => {
    const deleted = await deletePerson(tx, found, unprojectNode);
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
  // What the install keeps of sends to them (s46-gate): ids and times only.
  await (db as Partial<ReceptionistStore>).install?.outgoing.forget(found.contactIds);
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
      ...(cleared ? [] : [NOTES.busy]),
    ],
  };
}
