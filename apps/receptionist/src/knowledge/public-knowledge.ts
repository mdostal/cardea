// What a caller can hear (D38): the single door from a conversation to a receptionist's knowledge,
// and the only module of `knowledge/` the conversation path may import. Public knowledge is read from
// the receptionist's own database whatever memory adapter is selected; an adapter's own `public()` is
// never asked, so an outside memory system cannot supply what a caller hears.
import { guardedPublicReader, type PublicKnowledgeReader } from '@cardea/conversation/public';
import { readSettings } from '../settings/service.js';
import { sharedPublic } from './levels.js';

export { type AnswerEntry, type LevelSearch, levelSearchFor } from './levels.js';

import { PUBLIC_ENTRY_DROPPED, writeAudit } from '../log/audit.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { type DropReason, projectionReader } from './projection.js';

/** The bad rows already written to the audit log, so one bad row is one line and not one per turn. */
const audited = new WeakMap<object, Set<string>>();

/**
 * The public entries of one receptionist, read from its own open database (`scope`) behind the guarded reader: checked, copied, and
 * empty on any failure.
 */
export function publicKnowledgeFor(scope: ReceptionistStore): Required<PublicKnowledgeReader> {
  const seen = audited.get(scope) ?? new Set<string>();
  audited.set(scope, seen);
  const onDrop = async (id: string, reason: DropReason): Promise<void> => {
    const line = `${reason}:${id}`;
    if (seen.has(line)) return;
    seen.add(line);
    try {
      await writeAudit(scope, {
        kind: PUBLIC_ENTRY_DROPPED,
        actor: 'system',
        receptionistId: scope.receptionistId,
        reason,
        // The id of a planted row can be any text; only one shaped like an id is written.
        ...(/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? { subjectId: id } : {}),
      });
    } catch {
      // The row is left out whether or not it could be recorded; the next read tries again.
      seen.delete(line);
    }
  };
  const reader = projectionReader(scope, onDrop);
  return guardedPublicReader(async () => {
    const levels = (await readSettings(scope)).document.knowledge?.levels;
    if (!levels) return { public: () => reader };
    const local = levels.includes('public');
    const scoped: Required<PublicKnowledgeReader> = {
      list: async () => [...(local ? await reader.list() : []), ...(await sharedPublic(scope, levels))],
      get: async (id) =>
        (local ? await reader.get(id) : undefined) ?? (await sharedPublic(scope, levels)).find((e) => e.id === id),
      search: async (query, opts) => [
        ...(local ? await reader.search(query, opts) : []),
        ...(await sharedPublic(scope, levels, query)),
      ],
    };
    return { public: () => scoped };
  });
}
