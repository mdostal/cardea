// The only cross-receptionist read. Check both ownership stamps before querying an owner file.
// Level and contact restrictions are SQL predicates, before text leaves the store.
import { createHash } from 'node:crypto';
import type { ContactRef } from '@cardea/conversation';
import { type PublicEntry, PublicEntrySchema } from '@cardea/conversation/public';
import { type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { catalogue, grants, isOutsideLevel, type KnowledgeLevel } from './catalogue.js';
import { projectionReader } from './projection.js';
import { relevance, stemsOf } from './relevance.js';

export type AnswerEntry = PublicEntry & { confidential?: boolean };
export type Audience = 'guests' | 'operator_only';
/** The entries of the granted levels that match `words`; every one of them without words. */
export type LevelSearch = (words: string | undefined, contact: ContactRef) => Promise<readonly AnswerEntry[]>;

/** How a path reads levels beyond its audience. */
export interface LevelWall {
  /**
   * Only what a guest may hear, as for an outside persona: set for an inside role on a path that is not verified
   * as inside (PANT-3339), such as a public number reaching it.
   */
  outsideOnly?: boolean;
}

async function owners<T>(scope: ReceptionistStore, read: (db: Store, id: string) => Promise<T[]>): Promise<T[]> {
  const install = scope.install;
  const out = await read(scope, scope.receptionistId);
  if (!install) return out;
  for (const row of await install.listReceptionists()) {
    if (row.state !== 'ready' || row.id === scope.receptionistId) continue;
    const items = await readReceptionistFile(install.home, row.slug, async (db) => {
      const valid = await db.get(
        "select 1 from meta where key='instance_id' and value=? and exists(select 1 from meta where key='receptionist_id' and value=?)",
        [install.instanceId, row.id],
      );
      return valid ? read(db, row.id) : [];
    });
    out.push(...items);
  }
  return out;
}

function scopedId(owner: string, id: string) {
  return (
    'shared-' +
    createHash('sha256')
      .update(JSON.stringify([owner, id]))
      .digest('hex')
      .slice(0, 40)
  );
}

async function named(
  db: Store,
  levels: readonly KnowledgeLevel[],
  contact?: ContactRef,
  words?: string,
): Promise<AnswerEntry[]> {
  if (!levels.length) return [];
  const vouched =
    contact?.assurance === 'verified' || contact?.assurance === 'carrier_attested' ? contact.contactId : null;
  const rows = await db.all<PublicEntry & { level: string }>(
    `select id,kind,title,body,substr(updated_at,1,10) updated_at,
 coalesce(json_extract(props_json,'$.level'),'private') as level from kg_nodes
 where provenance='operator' and visibility='private' and id glob 'kn-*'
 and kind in ('info','offer','faq','policy')
 and ((contact_id is null and level in (select value from json_each(?)))
 or (contact_id=? and level in (select value from json_each(?))))
 order by id`,
    [
      JSON.stringify(levels.filter((l) => !l.per_contact).map((l) => l.id)),
      vouched,
      JSON.stringify(levels.filter((l) => l.per_contact).map((l) => l.id)),
    ],
  );
  const stems = words === undefined ? undefined : stemsOf(words);
  return rows.flatMap(({ level, ...row }) => {
    const definition = levels.find((l) => l.id === level);
    // Stems, as the public search's porter tokenizer does: "working" finds "Work in progress" (PANT-2678).
    if (!definition || (stems !== undefined && relevance(stems, row) === 0)) return [];
    const parsed = PublicEntrySchema.safeParse({
      ...row,
      kind: String(row.kind) === 'policy' && definition.kind !== 'sayable' ? 'info' : row.kind,
    });
    if (!parsed.success) return [];
    return [definition.kind === 'judgement' ? { ...parsed.data, confidential: true } : parsed.data];
  });
}

// Without an explicit grant the existing local projection is the entire public surface.
export async function sharedPublic(
  scope: ReceptionistStore,
  ids: readonly string[],
  words?: string,
): Promise<PublicEntry[]> {
  const install = scope.install;
  if (!install || !ids.length) return [];
  const levels = catalogue((await install.installSettings()).knowledge_levels).filter(
    (l) => ids.includes(l.id) && l.kind === 'sayable' && !l.per_contact && l.id !== 'public',
  );
  if (!levels.length && !ids.includes('public')) return [];
  return owners(scope, async (db, owner) => {
    const entries: PublicEntry[] = await named(db, levels, undefined, words);
    if (owner !== scope.receptionistId && ids.includes('public')) {
      // Never trust a stale or planted install row after a withdrawal or failed write.
      const current = projectionReader(db);
      const checked = words === undefined ? await current.list() : await current.search(words);
      const rows = new Map((await install.publicEntries(owner)).map((e) => [e.id, e]));
      for (const e of checked) {
        const row = rows.get(e.id);
        if (
          row &&
          row.kind === e.kind &&
          row.title === e.title &&
          row.body === e.body &&
          row.updated_at === e.updated_at
        )
          entries.push(e);
      }
    }
    return entries.map((e) => (owner === scope.receptionistId ? e : { ...e, id: scopedId(owner, e.id) }));
  });
}

export function levelSearchFor(scope: ReceptionistStore, audience: Audience, wall: LevelWall = {}): LevelSearch {
  return async (words, contact) => {
    const ids = await grantedLevels(scope);
    if (!ids?.length || !scope.install) return [];
    const outside = wall.outsideOnly === true || (await isOutsidePersona(scope));
    const levels = catalogue((await scope.install.installSettings()).knowledge_levels).filter(
      (l) =>
        ids.includes(l.id) &&
        (!outside || isOutsideLevel(l)) &&
        (l.kind === 'private' ? audience === 'operator_only' : l.kind === 'judgement' || l.per_contact),
    );
    if (!levels.length) return [];
    return owners(scope, (db) => named(db, levels, contact, words));
  };
}

/**
 * The ids of the knowledge levels this receptionist reads on a path (D58), for what it may name of them, such as
 * its example tasks (PANT-3003): `public`, and each level it is granted that the audience may hear, by the same
 * rule as `levelSearchFor` (a private level only where only the operator talks to it, and no internal level for an
 * outside persona, nor where the wall asks for outside levels only).
 */
export async function readableLevelIds(
  scope: ReceptionistStore,
  audience: Audience,
  wall: LevelWall = {},
): Promise<ReadonlySet<string>> {
  const ids = (await grantedLevels(scope)) ?? [];
  const levels = scope.install ? catalogue((await scope.install.installSettings()).knowledge_levels) : [];
  const outside = wall.outsideOnly === true || (await isOutsidePersona(scope));
  const readable = new Set<string>(['public']);
  for (const level of levels) {
    if (
      ids.includes(level.id) &&
      (!outside || isOutsideLevel(level)) &&
      (level.kind !== 'private' || audience === 'operator_only')
    )
      readable.add(level.id);
  }
  return readable;
}

// The conversation dependency graph cannot reach the settings service or any operator operation.
export async function grantedLevels(scope: Store): Promise<string[] | undefined> {
  const row = await scope.get<{ document: string }>('select document from settings where singleton=1');
  if (!row) return undefined;
  const { knowledge } = JSON.parse(row.document);
  return knowledge?.levels === undefined ? undefined : grants.parse(knowledge.levels);
}

/** True when this receptionist's `persona.audience` is `outside`. Read here, not through the settings service. */
export async function isOutsidePersona(scope: Store): Promise<boolean> {
  const row = await scope.get<{ document: string }>('select document from settings where singleton=1');
  if (!row) return false;
  return (JSON.parse(row.document) as { persona?: { audience?: unknown } }).persona?.audience === 'outside';
}
