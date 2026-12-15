// Exporting a receptionist's knowledge (plan section 4.9): JSON Lines, one record for every node, key
// and edge, then a trailer with the counts. The file holds text from outside and people's names and
// numbers, so it is private (0600), never overwrites anything and is never written inside a git work
// tree. Cardea never reads it back.
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { ExportRecord, MemoryCapability } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import { isInsideGitWorkTree } from '../lifecycle/paths.js';
import type { DataScope } from './erase.js';
import { findPerson, rememberedOf } from './person.js';
import { DataHandlingRefusal, type ExportCounts, type ExportInput, type ExportResult } from './types.js';

/** Over the API and MCP a file may be written only here. */
export const EXPORTS_DIR = 'exports';

/** Checks where the file goes and returns its real path; refuses before anything is read. */
export function exportTarget(home: HomePath, input: Pick<ExportInput, 'to' | 'surface'>): string {
  const wanted = resolve(input.to);
  const exportsDir = join(home, EXPORTS_DIR);
  if (input.surface !== 'cli') {
    if (dirname(wanted) !== resolve(exportsDir)) {
      throw new DataHandlingRefusal(
        'A file asked for over the API or MCP must be directly under the exports directory of the instance home. Nothing was written.',
      );
    }
    if (!existsSync(exportsDir)) mkdirSync(exportsDir, { mode: 0o700 });
    if (!lstatSync(exportsDir).isDirectory()) {
      throw new DataHandlingRefusal('The exports directory of the instance home is not a real directory.');
    }
  }
  let parent: string;
  try {
    parent = realpathSync(dirname(wanted));
  } catch {
    throw new DataHandlingRefusal(
      'The directory of the --to file does not exist. Create it first. Nothing was written.',
    );
  }
  const target = join(parent, basename(wanted));
  if (isInsideGitWorkTree(parent)) {
    throw new DataHandlingRefusal(
      'The --to file is inside a git work tree, where private data could be committed. Choose a directory outside it. Nothing was written.',
    );
  }
  return target;
}

type Line =
  | ExportRecord
  | { type: 'remembered'; contactId: string; key: string; value: unknown; provenance: unknown }
  | {
      type: 'booking';
      id: string;
      contactId: string | null;
      eventTypeId: string;
      slotStart: string;
      state: string;
      attendeeName: string;
      attendeeEmail: string | null;
      attendeePhone: string | null;
      note: string | null;
      createdAt: string;
    }
  | { type: 'trailer'; counts: ExportCounts };

/** Opens a new private file; refuses one that exists, a symlink included. */
function createPrivate(path: string): number {
  try {
    return openSync(path, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new DataHandlingRefusal('The --to file already exists. Choose a new name. Nothing was written.');
    }
    throw new DataHandlingRefusal('The --to file could not be created. Check the directory. Nothing was written.');
  }
}

/**
 * Writes the export. `stores` are the memories to read: the selected adapter, and the receptionist's own
 * when public knowledge is kept apart from it.
 */
export async function exportKnowledge(
  home: HomePath,
  scope: DataScope,
  stores: readonly { adapterId: string; memory: MemoryCapability }[],
  input: ExportInput,
): Promise<ExportResult> {
  const file = exportTarget(home, input);
  const notes: string[] = [];
  const readable = stores.filter(({ adapterId, memory }) => {
    if (memory.export !== undefined && memory.features().export) return true;
    notes.push(`${adapterId} offers no export, so what it holds is not in the file.`);
    return false;
  });
  if (readable.length === 0) throw new DataHandlingRefusal(`${scope.adapterId} offers no export. Nothing was written.`);

  const person = input.person === undefined ? undefined : await findPerson(scope.db, scope, input.person);
  const wantedNodes = person && new Set([...person.nodeIds, ...person.localNodeIds]);

  const counts: ExportCounts = { nodes: 0, keys: 0, edges: 0, remembered: 0 };
  const fd = createPrivate(file);
  const write = (line: Line) => writeSync(fd, `${JSON.stringify(line)}\n`);
  try {
    for (const { memory } of readable) {
      for await (const record of memory.export?.() ?? []) {
        if (record.type === 'node') {
          if (wantedNodes && !wantedNodes.has(record.node.id)) continue;
          counts.nodes++;
        } else if (record.type === 'key') {
          if (wantedNodes && !wantedNodes.has(record.nodeId)) continue;
          counts.keys++;
        } else {
          if (wantedNodes && !wantedNodes.has(record.edge.from) && !wantedNodes.has(record.edge.to)) continue;
          counts.edges++;
        }
        write(record);
      }
    }
    if (person !== undefined) {
      for (const { contactId, key, record } of await rememberedOf(scope.db, person.contactIds)) {
        write({ type: 'remembered', contactId, key, value: record.value, provenance: record.provenance });
        counts.remembered++;
      }
      if (person.contactIds.length > 0) {
        const bookings = await scope.db.all<{
          id: string;
          contact_id: string | null;
          event_type_id: string;
          slot_start: string;
          state: string;
          attendee_name: string;
          attendee_email: string | null;
          attendee_phone: string | null;
          note: string | null;
          created_at: string;
        }>(
          `select id, contact_id, event_type_id, slot_start, state, attendee_name, attendee_email, attendee_phone, note, created_at
           from booking_requests where contact_id in (select value from json_each(?))`,
          [JSON.stringify(person.contactIds)],
        );
        for (const b of bookings) {
          write({
            type: 'booking',
            id: b.id,
            contactId: b.contact_id,
            eventTypeId: b.event_type_id,
            slotStart: b.slot_start,
            state: b.state,
            attendeeName: b.attendee_name,
            attendeeEmail: b.attendee_email,
            attendeePhone: b.attendee_phone,
            note: b.note,
            createdAt: b.created_at,
          });
        }
      }
      notes.push('Calls and messages are not in this file: read them with cardea calls show and cardea messages show.');
    }
    write({ type: 'trailer', counts });
  } catch (error) {
    closeSync(fd);
    // A file that stops half way would look like a whole export.
    rmSync(file, { force: true });
    throw error;
  }
  closeSync(fd);
  return { file, counts, notes };
}
