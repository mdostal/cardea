// SQLite implementation of `GraphStorage` for `memory.builtin` (M5-G, D10, D18, D29).
// Uses `Store` from `store/sqlite.ts` so `node:sqlite` stays in one file (M5.16).
// All SQL is parameterised; FTS5 queries are built from tokens quoted by `quoteFtsQuery` so
// caller or operator text can never be FTS syntax (M5.12). What is public is not decided here: every
// node write and removal hands the node to `knowledge/projection.ts` in the same transaction.
import type { MemoryProvenance, MemoryVisibility } from '@cardea/conversation';
import type {
  GraphStorage,
  KnowledgeKeyKind,
  KnowledgePropValue,
  StoredEdgeRow,
  StoredNodeRow,
  TextIndexName,
  TextSearchHit,
} from '@cardea/conversation/public';
import { contactIdFor } from '../../../knowledge/contact-id.js';
import { quoteFtsQuery } from '../../../knowledge/fts.js';
import { projectionReader, projectNode, unprojectNode } from '../../../knowledge/projection.js';

export { quoteFtsQuery };

/** Minimal SQLite store interface (structurally satisfied by `Store` in `store/sqlite.ts`). */
export interface SqlStore {
  exec(sql: string): Promise<void>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: SqlStore) => Promise<T>): Promise<T>;
}

interface DbNodeRow {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  props_json: string;
  visibility: string;
  provenance: string;
  contact_id: string | null;
  created_at: string;
  updated_at: string;
}

interface DbKeyRow {
  node_id: string;
  kind: KnowledgeKeyKind;
  value: string;
  normalised: string;
  contact_id: string | null;
}

interface DbEdgeRow {
  from_id: string;
  to_id: string;
  rel: string;
  valid_from: string | null;
  valid_to: string | null;
  visibility: MemoryVisibility;
  provenance: MemoryProvenance;
}

interface DbFtsHit {
  node_id: string;
  rank: number;
  snippet: string | null;
}

function parseProps(json: string): Record<string, KnowledgePropValue> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, KnowledgePropValue>;
    }
  } catch {
    // Fall through to empty props.
  }
  return {};
}

function toStoredNode(row: DbNodeRow): StoredNodeRow {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    ...(row.body !== null ? { body: row.body } : {}),
    props: parseProps(row.props_json),
    visibility: row.visibility,
    provenance: row.provenance,
    ...(row.contact_id !== null ? { contactId: row.contact_id } : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toStoredEdge(row: DbEdgeRow): StoredEdgeRow {
  return {
    from: row.from_id,
    to: row.to_id,
    rel: row.rel,
    ...(row.valid_from !== null ? { valid_from: row.valid_from } : {}),
    ...(row.valid_to !== null ? { valid_to: row.valid_to } : {}),
    visibility: row.visibility,
    provenance: row.provenance,
  };
}

function ftsTable(index: TextIndexName): 'kg_fts' | 'kg_public_fts' {
  return index === 'public' ? 'kg_public_fts' : 'kg_fts';
}

export interface SqliteGraphStorageOptions {
  /** Receptionist contact salt; when provided, phone key rows also store their derived contact_id. */
  contactSalt?: string;
}

export interface SqliteGraphStorage extends GraphStorage {
  /** Finds person/entity nodes whose phone key carries this derived contact id. */
  findNodesByContactId(contactId: string): Promise<readonly StoredNodeRow[]>;
}

/** SQLite-backed `GraphStorage` over one receptionist's migrated database. */
export function createSqliteGraphStorage(db: SqlStore, opts: SqliteGraphStorageOptions = {}): SqliteGraphStorage {
  let secureDeleteReady = false;
  const ensureSecureDelete = async (): Promise<void> => {
    if (secureDeleteReady) return;
    await db.exec('pragma secure_delete = on');
    secureDeleteReady = true;
  };

  const storage: SqliteGraphStorage = {
    publicReader: projectionReader(db),

    async putNode(row) {
      await ensureSecureDelete();
      await db.transaction(async (tx) => {
        await tx.run(
          `insert into kg_nodes (id, kind, title, body, props_json, visibility, provenance, contact_id, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (id) do update set
           kind = excluded.kind,
           title = excluded.title,
           body = excluded.body,
           props_json = excluded.props_json,
           visibility = excluded.visibility,
           provenance = excluded.provenance,
           contact_id = excluded.contact_id,
           updated_at = excluded.updated_at`,
          [
            row.id,
            row.kind,
            row.title,
            row.body ?? null,
            JSON.stringify(row.props ?? {}),
            row.visibility === 'public' ? 'public' : 'private',
            row.provenance === 'operator' || row.provenance === 'transcript' || row.provenance === 'summary'
              ? row.provenance
              : 'external',
            row.contactId ?? null,
            row.created_at,
            row.updated_at,
          ],
        );
        await projectNode(tx, row);
      });
    },

    async getNode(id) {
      const row = await db.get<DbNodeRow>(
        'select id, kind, title, body, props_json, visibility, provenance, contact_id, created_at, updated_at from kg_nodes where id = ?',
        [id],
      );
      return row === undefined ? undefined : toStoredNode(row);
    },

    async deleteNode(id) {
      await ensureSecureDelete();
      return db.transaction(async (tx) => {
        await unprojectNode(tx, id);
        return (await tx.run('delete from kg_nodes where id = ?', [id])).changes > 0;
      });
    },

    async listNodes(listOpts = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (listOpts.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(listOpts.kind);
      }
      if (listOpts.after !== undefined) {
        clauses.push('id > ?');
        params.push(listOpts.after);
      }
      const where = clauses.length > 0 ? `where ${clauses.join(' and ')}` : '';
      let limitClause = '';
      if (listOpts.limit !== undefined) {
        limitClause = 'limit ?';
        params.push(Math.max(0, Math.trunc(listOpts.limit)));
      }
      const rows = await db.all<DbNodeRow>(
        `select id, kind, title, body, props_json, visibility, provenance, contact_id, created_at, updated_at
         from kg_nodes ${where} order by id asc ${limitClause}`,
        params,
      );
      return rows.map(toStoredNode);
    },

    async allNodes() {
      const rows = await db.all<DbNodeRow>(
        'select id, kind, title, body, props_json, visibility, provenance, contact_id, created_at, updated_at from kg_nodes order by id asc',
      );
      return rows.map(toStoredNode);
    },

    async nodesByContact(contactId) {
      const rows = await db.all<DbNodeRow>(
        `select distinct n.id, n.kind, n.title, n.body, n.props_json, n.visibility, n.provenance, n.contact_id, n.created_at, n.updated_at
         from kg_nodes n
         where n.contact_id = ?
         union
         select distinct n.id, n.kind, n.title, n.body, n.props_json, n.visibility, n.provenance, n.contact_id, n.created_at, n.updated_at
         from kg_nodes n
         join kg_node_keys k on k.node_id = n.id
         where k.contact_id = ?`,
        [contactId, contactId],
      );
      return rows.map(toStoredNode);
    },

    async findNodesByContactId(contactId) {
      const rows = await db.all<DbNodeRow>(
        `select distinct n.id, n.kind, n.title, n.body, n.props_json, n.visibility, n.provenance, n.contact_id, n.created_at, n.updated_at
         from kg_nodes n
         join kg_node_keys k on k.node_id = n.id
         where k.contact_id = ?
         order by n.id asc`,
        [contactId],
      );
      return rows.map(toStoredNode);
    },

    async replaceKeys(nodeId, rows) {
      await ensureSecureDelete();
      return db.transaction(async (tx) => {
        const deleted = await tx.run('delete from kg_node_keys where node_id = ?', [nodeId]);
        for (const row of rows) {
          let derivedContactId: string | null = null;
          if (row.kind === 'phone' && opts.contactSalt !== undefined && row.normalised.length > 0) {
            derivedContactId = contactIdFor(opts.contactSalt, 'phone', row.value);
          }
          await tx.run(
            `insert into kg_node_keys (kind, normalised, node_id, value, contact_id)
             values (?, ?, ?, ?, ?)
             on conflict (kind, normalised, node_id) do update set
               value = excluded.value,
               contact_id = excluded.contact_id`,
            [row.kind, row.normalised, nodeId, row.value, derivedContactId],
          );
        }
        return deleted.changes;
      });
    },

    async keysForNode(nodeId) {
      const rows = await db.all<DbKeyRow>(
        'select node_id, kind, value, normalised, contact_id from kg_node_keys where node_id = ? order by kind asc, normalised asc',
        [nodeId],
      );
      return rows.map((r) => ({ nodeId: r.node_id, kind: r.kind, value: r.value, normalised: r.normalised }));
    },

    async findNodesByKey(kind, normalised) {
      if (normalised.length === 0) return [];
      const rows = await db.all<{ node_id: string }>(
        'select node_id from kg_node_keys where kind = ? and normalised = ? order by node_id asc',
        [kind, normalised],
      );
      return rows.map((r) => r.node_id);
    },

    async deleteKeysForNode(nodeId) {
      await ensureSecureDelete();
      const res = await db.run('delete from kg_node_keys where node_id = ?', [nodeId]);
      return res.changes;
    },

    async allKeys() {
      const rows = await db.all<DbKeyRow>(
        'select node_id, kind, value, normalised, contact_id from kg_node_keys order by node_id asc, kind asc, normalised asc',
      );
      return rows.map((r) => ({ nodeId: r.node_id, kind: r.kind, value: r.value, normalised: r.normalised }));
    },

    async putEdge(row) {
      await db.run(
        `insert into kg_edges (from_id, to_id, rel, valid_from, valid_to, visibility, provenance)
         values (?, ?, ?, ?, ?, ?, ?)
         on conflict (from_id, to_id, rel) do update set
           valid_from = excluded.valid_from,
           valid_to = excluded.valid_to,
           visibility = excluded.visibility,
           provenance = excluded.provenance`,
        [
          row.from,
          row.to,
          row.rel,
          row.valid_from ?? null,
          row.valid_to ?? null,
          row.visibility === 'public' ? 'public' : 'private',
          row.provenance,
        ],
      );
    },

    async deleteEdge(from, to, rel) {
      await ensureSecureDelete();
      const res = await db.run('delete from kg_edges where from_id = ? and to_id = ? and rel = ?', [from, to, rel]);
      return res.changes > 0;
    },

    async edgesFrom(from, rel) {
      const rows =
        rel === undefined
          ? await db.all<DbEdgeRow>(
              'select from_id, to_id, rel, valid_from, valid_to, visibility, provenance from kg_edges where from_id = ?',
              [from],
            )
          : await db.all<DbEdgeRow>(
              'select from_id, to_id, rel, valid_from, valid_to, visibility, provenance from kg_edges where from_id = ? and rel = ?',
              [from, rel],
            );
      return rows.map(toStoredEdge);
    },

    async deleteEdgesForNode(nodeId) {
      await ensureSecureDelete();
      const res = await db.run('delete from kg_edges where from_id = ? or to_id = ?', [nodeId, nodeId]);
      return res.changes;
    },

    async allEdges() {
      const rows = await db.all<DbEdgeRow>(
        'select from_id, to_id, rel, valid_from, valid_to, visibility, provenance from kg_edges order by from_id asc, to_id asc, rel asc',
      );
      return rows.map(toStoredEdge);
    },

    async neighbours(id, neighbourOpts = {}) {
      const maxDepth = Math.min(Math.max(1, Math.trunc(neighbourOpts.depth ?? 1)), 3);
      const at = neighbourOpts.at ?? new Date().toISOString();
      const rel = neighbourOpts.rel;

      const rows =
        rel === undefined
          ? await db.all<DbNodeRow>(
              `with recursive reach(node_id, depth) as (
                 select e.to_id, 1
                 from kg_edges e
                 where e.from_id = ?
                   and (e.valid_from is null or e.valid_from <= ?)
                   and (e.valid_to is null or e.valid_to >= ?)
                 union
                 select e.to_id, r.depth + 1
                 from reach r
                 join kg_edges e on e.from_id = r.node_id
                 where r.depth < ?
                   and (e.valid_from is null or e.valid_from <= ?)
                   and (e.valid_to is null or e.valid_to >= ?)
               )
               select distinct n.id, n.kind, n.title, n.body, n.props_json, n.visibility, n.provenance, n.contact_id, n.created_at, n.updated_at
               from reach r
               cross join kg_nodes n on n.id = r.node_id
               where r.node_id != ?`,
              [id, at, at, maxDepth, at, at, id],
            )
          : await db.all<DbNodeRow>(
              `with recursive reach(node_id, depth) as (
                 select e.to_id, 1
                 from kg_edges e
                 where e.from_id = ?
                   and e.rel = ?
                   and (e.valid_from is null or e.valid_from <= ?)
                   and (e.valid_to is null or e.valid_to >= ?)
                 union
                 select e.to_id, r.depth + 1
                 from reach r
                 join kg_edges e on e.from_id = r.node_id
                 where r.depth < ?
                   and e.rel = ?
                   and (e.valid_from is null or e.valid_from <= ?)
                   and (e.valid_to is null or e.valid_to >= ?)
               )
               select distinct n.id, n.kind, n.title, n.body, n.props_json, n.visibility, n.provenance, n.contact_id, n.created_at, n.updated_at
               from reach r
               cross join kg_nodes n on n.id = r.node_id
               where r.node_id != ?`,
              [id, rel, at, at, maxDepth, rel, at, at, id],
            );
      return rows.map(toStoredNode);
    },

    async indexText(index, id, title, body) {
      if (index === 'public') throw new Error('the public index is written only by the projection');
      const table = ftsTable(index);
      await db.transaction(async (tx) => {
        await tx.run(`delete from ${table} where node_id = ?`, [id]);
        await tx.run(`insert into ${table} (node_id, title, body) values (?, ?, ?)`, [id, title, body]);
      });
    },

    async removeText(index, id) {
      await ensureSecureDelete();
      if (index === 'public') {
        await db.transaction((tx) => unprojectNode(tx, id));
        return;
      }
      const table = ftsTable(index);
      await db.transaction(async (tx) => {
        const res = await tx.run(`delete from ${table} where node_id = ?`, [id]);
        if (res.changes > 0) {
          // Optimize merges FTS5 segments and purges deleted tokens from shadow tables (M5.14).
          await tx.run(`insert into ${table}(${table}) values('optimize')`);
        }
      });
    },

    async searchText(index, query, limit) {
      if (limit <= 0) return [];
      const ftsQuery = quoteFtsQuery(query);
      if (ftsQuery.length === 0) return [];
      const table = ftsTable(index);
      const rows = await db.all<DbFtsHit>(
        `select node_id, bm25(${table}) as rank, snippet(${table}, 2, '', '', '...', 24) as snippet
         from ${table}
         where ${table} match ?
         order by rank asc, node_id asc
         limit ?`,
        [ftsQuery, Math.trunc(limit)],
      );
      return rows.map(
        (r): TextSearchHit => ({
          id: r.node_id,
          // bm25 returns negative values where more negative is better; convert to positive score.
          score: Math.abs(r.rank) + 1,
          ...(r.snippet !== null && r.snippet.length > 0 ? { snippet: r.snippet } : {}),
        }),
      );
    },
  };

  return Object.freeze(storage);
}
