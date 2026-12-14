// Contact import execution (M5-K): writes imported people and organizations through `graph('import')`
// (always private, provenance `external`, `relates_to_operator` = `imported`). Never changes an
// existing relation, never creates `same_as`, runs in one transaction when supported, and returns a
// report of counts + first 20 row numbers with zero contact text.
import { createHash } from 'node:crypto';
import type { KnowledgeGraph, KnowledgeKey, KnowledgeNode, KnowledgePropValue } from '@cardea/conversation';
import { contactIdFor } from '../contact-id.js';
import { OPERATOR_NODE_ID } from '../service.js';
import {
  type ColumnMap,
  type ContactImportFormat,
  type ParsedContactRow,
  parseContactImport,
} from './parse.js';

export const REPORT_MAX_ROWS = 20;

export interface RowBucket {
  readonly count: number;
  readonly rows: readonly number[];
}

export interface SkippedBucket extends RowBucket {
  readonly reasons: Readonly<Record<string, number>>;
}

export interface ContactImportReport {
  readonly file: string;
  readonly format: ContactImportFormat;
  readonly dry_run: boolean;
  readonly added: RowBucket;
  readonly updated: RowBucket;
  readonly skipped: SkippedBucket;
  readonly conflicts: RowBucket;
  readonly dropped_values: RowBucket;
}

export interface ContactImportOptions {
  readonly fileName: string;
  readonly text: string;
  readonly format?: ContactImportFormat | undefined;
  readonly map?: ColumnMap | undefined;
  readonly dryRun?: boolean | undefined;
  readonly now?: () => string;
  /** Test seam: invoked before writing each row inside the transaction (M5.38). */
  readonly onBeforeRowWrite?: ((rowNumber: number) => void) | undefined;
}

export interface ContactImportDeps {
  readonly contactSalt: string;
  readonly readGraph: () => KnowledgeGraph;
  /** Runs `fn` with an import-role graph inside one transaction when the adapter supports it. */
  readonly withImportTransaction: <T>(fn: (graph: KnowledgeGraph) => Promise<T>) => Promise<T>;
}

interface MutableBucket {
  count: number;
  rows: number[];
}

function makeBucket(): MutableBucket {
  return { count: 0, rows: [] };
}

function record(bucket: MutableBucket, rowNumber: number, delta = 1): void {
  bucket.count += delta;
  if (bucket.rows.length < REPORT_MAX_ROWS && bucket.rows[bucket.rows.length - 1] !== rowNumber) {
    bucket.rows.push(rowNumber);
  }
}

function strProp(props: Readonly<Record<string, KnowledgePropValue>>, key: string): string | null {
  const val = props[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function orgNodeId(name: string): string {
  const hash = createHash('sha256').update(`org:${name.toLowerCase()}`, 'utf8').digest('hex').slice(0, 24);
  return `org-${hash}`;
}

function keysForPerson(title: string, email: string | null, phone: string | null): KnowledgeKey[] {
  const keys: KnowledgeKey[] = [{ kind: 'name', value: title }];
  if (email !== null) keys.push({ kind: 'email', value: email });
  if (phone !== null) keys.push({ kind: 'phone', value: phone });
  return keys;
}

/** Tracks in-flight person state during dry-run so duplicate rows within the same file are detected accurately. */
interface SimPerson {
  id: string;
  title: string;
  email: string | null;
  phone: string | null;
  worksAt: string | null;
}

export async function runContactImport(
  deps: ContactImportDeps,
  opts: ContactImportOptions,
): Promise<ContactImportReport> {
  const parsed = parseContactImport(opts.fileName, opts.text, {
    format: opts.format,
    map: opts.map,
  });
  const dryRun = opts.dryRun === true;
  const importTime = (opts.now ?? (() => new Date().toISOString()))();

  const added = makeBucket();
  const updated = makeBucket();
  const skipped = makeBucket();
  const skippedReasons: Record<string, number> = {};
  const conflicts = makeBucket();
  const droppedValues = makeBucket();

  const recordSkip = (rowNumber: number, reason: string) => {
    record(skipped, rowNumber);
    skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
  };

  if (dryRun) {
    const graph = deps.readGraph();
    const simById = new Map<string, SimPerson>();
    const simByEmail = new Map<string, string>();
    const simByPhone = new Map<string, string>();

    const lookupSim = async (kind: 'email' | 'phone', value: string): Promise<SimPerson | undefined> => {
      const memId = kind === 'email' ? simByEmail.get(value) : simByPhone.get(value);
      if (memId !== undefined) return simById.get(memId);
      const nodes = (await graph.lookup(kind, value)).filter(
        (n) => n.kind === 'person' && n.id !== OPERATOR_NODE_ID,
      );
      const node = nodes[0];
      if (node === undefined) return undefined;
      const existing = simById.get(node.id);
      if (existing !== undefined) return existing;
      const sim: SimPerson = {
        id: node.id,
        title: node.title,
        email: strProp(node.props, 'email'),
        phone: strProp(node.props, 'phone'),
        worksAt: strProp(node.props, 'works_at'),
      };
      simById.set(sim.id, sim);
      if (sim.email !== null) simByEmail.set(sim.email, sim.id);
      if (sim.phone !== null) simByPhone.set(sim.phone, sim.id);
      return sim;
    };

    for (const row of parsed.rows) {
      if (row.droppedValues > 0) record(droppedValues, row.rowNumber, row.droppedValues);
      if (row.email === null && row.phone === null) {
        recordSkip(row.rowNumber, 'no_valid_key');
        continue;
      }
      const byEmail = row.email !== null ? await lookupSim('email', row.email) : undefined;
      const byPhone = row.phone !== null ? await lookupSim('phone', row.phone) : undefined;
      if (byEmail !== undefined && byPhone !== undefined && byEmail.id !== byPhone.id) {
        record(conflicts, row.rowNumber);
        continue;
      }
      const match = byEmail ?? byPhone;
      if (match !== undefined) {
        let changed = false;
        if (match.title.length === 0 && row.name !== null) {
          match.title = row.name;
          changed = true;
        }
        if (match.email === null && row.email !== null) {
          match.email = row.email;
          simByEmail.set(row.email, match.id);
          changed = true;
        }
        if (match.phone === null && row.phone !== null) {
          match.phone = row.phone;
          simByPhone.set(row.phone, match.id);
          changed = true;
        }
        if (match.worksAt === null && row.org !== null) {
          match.worksAt = orgNodeId(row.org);
          changed = true;
        }
        if (changed) {
          record(updated, row.rowNumber);
        } else {
          recordSkip(row.rowNumber, 'duplicate');
        }
      } else {
        const contactId =
          row.phone !== null
            ? contactIdFor(deps.contactSalt, 'phone', row.phone)
            : contactIdFor(deps.contactSalt, 'email', row.email as string);
        const id = `person-${contactId.slice(3)}`;
        const sim: SimPerson = {
          id,
          title: row.name ?? row.email ?? (row.phone as string),
          email: row.email,
          phone: row.phone,
          worksAt: row.org !== null ? orgNodeId(row.org) : null,
        };
        simById.set(id, sim);
        if (sim.email !== null) simByEmail.set(sim.email, id);
        if (sim.phone !== null) simByPhone.set(sim.phone, id);
        record(added, row.rowNumber);
      }
    }

    return {
      file: opts.fileName,
      format: parsed.format,
      dry_run: true,
      added,
      updated,
      skipped: { ...skipped, reasons: skippedReasons },
      conflicts,
      dropped_values: droppedValues,
    };
  }

  await deps.withImportTransaction(async (graph) => {
    let operatorEnsured = false;
    const ensureOperator = async () => {
      if (operatorEnsured) return;
      if ((await graph.getNode(OPERATOR_NODE_ID)) === undefined) {
        await graph.upsertNode({
          id: OPERATOR_NODE_ID,
          kind: 'organization',
          title: 'Operator',
          visibility: 'private',
        });
      }
      operatorEnsured = true;
    };

    const ensureOrg = async (orgName: string): Promise<string> => {
      const id = orgNodeId(orgName);
      const existing = await graph.getNode(id);
      if (existing === undefined) {
        await graph.upsertNode({
          id,
          kind: 'organization',
          title: orgName,
          props: { import_file: opts.fileName, imported_at: importTime },
          visibility: 'private',
        });
        await graph.setKeys(id, [{ kind: 'name', value: orgName }]);
      }
      return id;
    };

    const lookupPerson = async (kind: 'email' | 'phone', value: string): Promise<KnowledgeNode | undefined> => {
      const nodes = await graph.lookup(kind, value);
      return nodes.find((n) => n.kind === 'person' && n.id !== OPERATOR_NODE_ID);
    };

    for (const row of parsed.rows) {
      if (row.droppedValues > 0) record(droppedValues, row.rowNumber, row.droppedValues);
      if (row.email === null && row.phone === null) {
        recordSkip(row.rowNumber, 'no_valid_key');
        continue;
      }

      const byEmail = row.email !== null ? await lookupPerson('email', row.email) : undefined;
      const byPhone = row.phone !== null ? await lookupPerson('phone', row.phone) : undefined;
      if (byEmail !== undefined && byPhone !== undefined && byEmail.id !== byPhone.id) {
        record(conflicts, row.rowNumber);
        continue;
      }

      const existing = byEmail ?? byPhone;
      if (existing !== undefined) {
        const props: Record<string, KnowledgePropValue> = { ...existing.props };
        let title = existing.title;
        let email = strProp(props, 'email');
        let phone = strProp(props, 'phone');
        let worksAt = strProp(props, 'works_at');
        let changed = false;

        if (title.length === 0 && row.name !== null) {
          title = row.name;
          changed = true;
        }
        if (email === null && row.email !== null) {
          email = row.email;
          props.email = row.email;
          changed = true;
        }
        if (phone === null && row.phone !== null) {
          phone = row.phone;
          props.phone = row.phone;
          changed = true;
        }
        let newOrgId: string | null = null;
        if (worksAt === null && row.org !== null) {
          newOrgId = await ensureOrg(row.org);
          worksAt = newOrgId;
          props.works_at = newOrgId;
          changed = true;
        }

        if (!changed) {
          recordSkip(row.rowNumber, 'duplicate');
          continue;
        }

        opts.onBeforeRowWrite?.(row.rowNumber);

        // Update missing fields only; never touch `operator_relation` or existing relations.
        const contactId =
          existing.contactId ??
          (phone !== null
            ? contactIdFor(deps.contactSalt, 'phone', phone)
            : contactIdFor(deps.contactSalt, 'email', email as string));
        await graph.upsertNode({
          id: existing.id,
          kind: 'person',
          title,
          props,
          visibility: 'private',
          contactId,
        });
        await graph.setKeys(existing.id, keysForPerson(title, email, phone));
        if (newOrgId !== null) {
          await graph.link({
            from: existing.id,
            to: newOrgId,
            rel: 'works_at',
            visibility: 'private',
            provenance: 'external',
          });
        }
        record(updated, row.rowNumber);
      } else {
        opts.onBeforeRowWrite?.(row.rowNumber);

        const contactId =
          row.phone !== null
            ? contactIdFor(deps.contactSalt, 'phone', row.phone)
            : contactIdFor(deps.contactSalt, 'email', row.email as string);
        const id = `person-${contactId.slice(3)}`;
        const title = row.name ?? row.email ?? (row.phone as string);
        const props: Record<string, KnowledgePropValue> = {
          operator_relation: 'imported',
          operator_relation_from: null,
          operator_relation_to: null,
          import_file: opts.fileName,
          imported_at: importTime,
        };
        if (row.email !== null) props.email = row.email;
        if (row.phone !== null) props.phone = row.phone;

        let orgId: string | null = null;
        if (row.org !== null) {
          orgId = await ensureOrg(row.org);
          props.works_at = orgId;
        }

        await ensureOperator();
        await graph.upsertNode({
          id,
          kind: 'person',
          title,
          props,
          visibility: 'private',
          contactId,
        });
        await graph.setKeys(id, keysForPerson(title, row.email, row.phone));
        await graph.link({
          from: id,
          to: OPERATOR_NODE_ID,
          rel: 'relates_to_operator',
          visibility: 'private',
          provenance: 'external',
        });
        if (orgId !== null) {
          await graph.link({
            from: id,
            to: orgId,
            rel: 'works_at',
            visibility: 'private',
            provenance: 'external',
          });
        }
        record(added, row.rowNumber);
      }
    }
  });

  return {
    file: opts.fileName,
    format: parsed.format,
    dry_run: false,
    added,
    updated,
    skipped: { ...skipped, reasons: skippedReasons },
    conflicts,
    dropped_values: droppedValues,
  };
}
