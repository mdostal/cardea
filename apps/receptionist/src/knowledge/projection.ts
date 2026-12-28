// The public projection (D38, D42): the one place that decides what a caller can hear, and the only
// writer of `kg_public` and its text index. The projection is a copy in its own table, so a mistake
// in a query cannot widen it. Reading it checks each row against its node once more, so a row that
// was planted, or left behind when a node was changed by hand, is dropped and never said.
import {
  PUBLIC_SEARCH_MAX_LIMIT,
  type PublicEntry,
  PublicEntrySchema,
  type PublicKnowledgeReader,
} from '@cardea/conversation/public';
import type { SqlStore } from '../adapters/memory/builtin/graph-storage.js';
import { quoteFtsQuery } from './fts.js';

/** The public entry kind of every node kind that can be public. A kind not listed is never projected. */
const ENTRY_KIND: ReadonlyMap<string, PublicEntry['kind']> = new Map([
  ['faq', 'faq'],
  ['offer', 'offer'],
  ['info', 'info'],
  ['policy', 'info'],
]);

/** What the decision needs to know of a node. */
export interface ProjectableNode {
  id: string;
  kind: string;
  title: string;
  body?: string | null;
  visibility?: unknown;
  props?: { readonly level?: unknown } | Readonly<Record<string, unknown>>;
  provenance?: unknown;
  contactId?: string | null;
  updated_at: string;
}

/**
 * The public entry of `node`, or undefined when a caller must never hear it. All of these must hold:
 * it is `public` and about no contact, the operator wrote it, its kind has a public form, and the
 * result is a valid `PublicEntry`.
 */
export function project(node: ProjectableNode): PublicEntry | undefined {
  if (node.props?.level !== undefined && node.props.level !== 'public') return undefined;
  if (node.visibility !== 'public') return undefined;
  // A record about a contact is private whatever its stored visibility says.
  if (node.contactId !== undefined && node.contactId !== null) return undefined;
  if (node.provenance !== 'operator') return undefined;
  const kind = ENTRY_KIND.get(node.kind);
  if (kind === undefined) return undefined;
  const parsed = PublicEntrySchema.safeParse({
    id: node.id,
    kind,
    title: node.title,
    body: node.body ?? '',
    updated_at: node.updated_at.slice(0, 10),
  });
  return parsed.success ? Object.freeze(parsed.data) : undefined;
}

async function insertEntry(tx: SqlStore, entry: PublicEntry): Promise<void> {
  await tx.run('insert into kg_public (id, kind, title, body, updated_at) values (?, ?, ?, ?, ?)', [
    entry.id,
    entry.kind,
    entry.title,
    entry.body,
    entry.updated_at,
  ]);
  await tx.run('insert into kg_public_fts (node_id, title, body) values (?, ?, ?)', [
    entry.id,
    entry.title,
    entry.body,
  ]);
}

/** Merges the index segments, so the words of a removed entry leave the file too (M5.14). */
const purgeIndex = (tx: SqlStore) => tx.run("insert into kg_public_fts (kg_public_fts) values ('optimize')");

/** Takes one node out of the projection. Returns whether it was in it. */
export async function unprojectNode(tx: SqlStore, id: string): Promise<boolean> {
  const removed = await tx.run('delete from kg_public where id = ?', [id]);
  if (removed.changes === 0) return false;
  await tx.run('delete from kg_public_fts where node_id = ?', [id]);
  await purgeIndex(tx);
  return true;
}

/** Brings the projection of one node in step with what was just written. Runs in the write's transaction. */
export async function projectNode(tx: SqlStore, node: ProjectableNode): Promise<void> {
  await unprojectNode(tx, node.id);
  const entry = project(node);
  if (entry === undefined) return;
  // An index row without its table row can only come from outside; it must not be found twice.
  await tx.run('delete from kg_public_fts where node_id = ?', [entry.id]);
  await insertEntry(tx, entry);
}

interface NodeColumns {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  visibility: string;
  provenance: string;
  contactId: string | null;
  updated_at: string;
}

/** Every entry the nodes give today, by id: what the projection must hold. */
async function freshEntries(db: SqlStore): Promise<PublicEntry[]> {
  const nodes = await db.all<NodeColumns>(
    `select id, kind, title, body, visibility, provenance, contact_id as contactId, updated_at
     from kg_nodes where visibility = 'public' and coalesce(json_extract(props_json,'$.level'),'public')='public' order by id asc`,
  );
  return nodes.flatMap((node) => project(node) ?? []);
}

/** Recomputes the whole projection from the nodes, in one transaction. Returns the entries before and after. */
export async function rebuildProjection(db: SqlStore): Promise<{ before: number; after: number }> {
  await db.exec('pragma secure_delete = on');
  return db.transaction(async (tx) => {
    const before = (await tx.run('delete from kg_public')).changes;
    await tx.run('delete from kg_public_fts');
    const entries = await freshEntries(tx);
    for (const entry of entries) await insertEntry(tx, entry);
    await purgeIndex(tx);
    return { before, after: entries.length };
  });
}

const sameRows = (a: readonly unknown[], b: readonly unknown[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/** True when the projection and its text index hold exactly what the nodes give. */
export async function projectionIsCurrent(db: SqlStore): Promise<boolean> {
  const wanted = await freshEntries(db);
  const rows = await db.all('select id, kind, title, body, updated_at from kg_public order by id asc');
  const indexed = await db.all('select node_id as id, title, body from kg_public_fts order by node_id asc');
  return (
    sameRows(
      rows,
      wanted.map(({ id, kind, title, body, updated_at }) => ({ id, kind, title, body, updated_at })),
    ) &&
    sameRows(
      indexed,
      wanted.map(({ id, title, body }) => ({ id, title, body })),
    )
  );
}

/** Why a projection row was not handed out: it is no valid entry, or its node does not give it. */
export type DropReason = 'not_valid' | 'not_projected';

interface ProjectionRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  updated_at: string;
  nodeId: string | null;
  nodeKind: string;
  nodeTitle: string;
  nodeBody: string | null;
  nodeVisibility: string;
  nodeProvenance: string;
  nodeContactId: string | null;
  nodeUpdatedAt: string;
}

const SELECT_ROWS = `select p.id, p.kind, p.title, p.body, p.updated_at,
    n.id as nodeId, n.kind as nodeKind, n.title as nodeTitle, n.body as nodeBody,
    n.visibility as nodeVisibility, n.provenance as nodeProvenance,
    n.contact_id as nodeContactId, n.updated_at as nodeUpdatedAt
  from kg_public p left join kg_nodes n on n.id = p.id and coalesce(json_extract(n.props_json,'$.level'),'public')='public'`;

/** The entry of one projection row, when it is valid and its node still gives exactly this entry. */
function checkRow(row: ProjectionRow): PublicEntry | DropReason {
  const { id, kind, title, body, updated_at } = row;
  const parsed = PublicEntrySchema.safeParse({ id, kind, title, body, updated_at });
  if (!parsed.success) return 'not_valid';
  if (row.nodeId === null) return 'not_projected';
  const fresh = project({
    id: row.nodeId,
    kind: row.nodeKind,
    title: row.nodeTitle,
    body: row.nodeBody,
    visibility: row.nodeVisibility,
    provenance: row.nodeProvenance,
    contactId: row.nodeContactId,
    updated_at: row.nodeUpdatedAt,
  });
  const entry = parsed.data;
  const same =
    fresh !== undefined &&
    fresh.kind === entry.kind &&
    fresh.title === entry.title &&
    fresh.body === entry.body &&
    fresh.updated_at === entry.updated_at;
  return same ? Object.freeze(entry) : 'not_projected';
}

/** Dropped rows must not use up the few places of a search, so a few more hits are looked at. */
const SEARCH_CANDIDATES = PUBLIC_SEARCH_MAX_LIMIT * 4;

/**
 * Reads the projection of one receptionist's database. A row that does not check out is left out and
 * reported to `onDrop`; nothing else of it is used.
 */
export function projectionReader(
  db: SqlStore,
  onDrop: (id: string, reason: DropReason) => Promise<void> = async () => {},
): Required<PublicKnowledgeReader> {
  const checked = async (rows: readonly ProjectionRow[]): Promise<PublicEntry[]> => {
    const entries: PublicEntry[] = [];
    for (const row of rows) {
      const result = checkRow(row);
      if (typeof result === 'string') await onDrop(row.id, result);
      else entries.push(result);
    }
    return entries;
  };
  const one = (id: string) => db.all<ProjectionRow>(`${SELECT_ROWS} where p.id = ?`, [id]);
  return Object.freeze({
    list: async () => Object.freeze(await checked(await db.all<ProjectionRow>(`${SELECT_ROWS} order by p.id asc`))),
    get: async (id: string) => (await checked(await one(id)))[0],
    search: async (query: string, opts?: { limit?: number }) => {
      const limit = Math.min(Math.max(1, Math.trunc(opts?.limit ?? PUBLIC_SEARCH_MAX_LIMIT)), PUBLIC_SEARCH_MAX_LIMIT);
      const words = quoteFtsQuery(query);
      if (words === '') return Object.freeze([]);
      const hits = await db.all<{ id: string }>(
        `select node_id as id from kg_public_fts where kg_public_fts match ?
         order by bm25(kg_public_fts) asc, node_id asc limit ?`,
        [words, SEARCH_CANDIDATES],
      );
      const entries: PublicEntry[] = [];
      for (const id of new Set(hits.map((hit) => hit.id))) {
        entries.push(...(await checked(await one(id))));
        if (entries.length >= limit) break;
      }
      return Object.freeze(entries);
    },
  });
}
