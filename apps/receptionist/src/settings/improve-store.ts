// The improvement loop's history and proposals in the receptionist's own database (PANT-3316, D106). Applying a
// change writes the settings document, one audit row per key and one version in one transaction; `undo` puts back
// what that version found, and is refused when a later change touched the same keys. A proposal waits for a person
// to agree, and goes stale when its setting changed since it was drafted.
//
// Audit rows name the key only: the values are text the loop drafted, and stay out of the log.

import type { JudgeArea } from '../calls/judge-facts.js';
import {
  type AutoKind,
  type ImproveChange,
  type ImproveHistory,
  type ImproveProposal,
  type ImproveSettings,
  ImproveUndoError,
  type ImproveVersion,
  type KeptChange,
  sameSetting,
} from '../core/improve.js';
import { type AuditActor, type AuditSurface, type ConfirmedVia, SETTINGS_CHANGED, writeAudit } from '../log/audit.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import {
  type ImproveSettingsOf,
  improveOf,
  improveSettingsIn,
  isImproveSettingKey,
  withImproveSettings,
} from './improve.js';
import { SettingsError } from './schema.js';
import { readSettings, writeSettings } from './service.js';

/** Who a change is recorded as made by. */
export interface ImproveBy {
  actor: AuditActor;
  via: AuditSurface;
  osUser?: string;
  confirmedVia?: ConfirmedVia;
  client?: string;
  tokenId?: string;
}

export type ProposalStatus = 'pending' | 'accepted' | 'stale';

/** One stored proposal. */
export interface StoredProposal {
  id: string;
  callId: string | null;
  createdAt: string;
  status: ProposalStatus;
  decidedAt: string | null;
  version: string | null;
  change: ImproveChange;
}

/** One stored version. */
export interface StoredVersion extends ImproveVersion {
  callId: string | null;
  createdAt: string;
  undoneAt: string | null;
}

export interface ImproveStore extends ImproveHistory {
  proposals: {
    /** Keeps a proposal and returns its id. */
    add(proposal: ImproveProposal): Promise<string>;
    list(status?: ProposalStatus): Promise<StoredProposal[]>;
    get(id: string): Promise<StoredProposal | undefined>;
    /** Applies a pending proposal as one version; stale (and refused) when its setting changed since. */
    accept(id: string): Promise<{ ok: true; version: ImproveVersion } | { ok: false; reason: string }>;
  };
  versions(): Promise<StoredVersion[]>;
  /** The loop's own settings: modes per kind, the bar and the budget. */
  options(): Promise<ImproveSettingsOf>;
}

const same = sameSetting;
const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
const parsed = (text: string | null): unknown => (text === null ? undefined : JSON.parse(text));

interface VersionRow {
  id: string;
  call_id: string | null;
  created_at: string;
  before_json: string;
  after_json: string;
  undone_at: string | null;
  area: string | null;
  from_score: number | null;
  to_score: number | null;
}

interface ProposalRow {
  id: string;
  call_id: string | null;
  created_at: string;
  setting_key: string;
  kind: string;
  before_json: string | null;
  after_json: string;
  why: string;
  area: string;
  from_score: number;
  to_score: number;
  status: ProposalStatus;
  decided_at: string | null;
  version_id: string | null;
}

/** A JSON object of setting values as stored; a key whose value is null was not set. */
function settingsOf(text: string): Record<string, unknown> {
  const values = JSON.parse(text) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === null ? undefined : value]));
}

const storedValues = (values: Readonly<Record<string, unknown>>) =>
  JSON.stringify(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value ?? null])));

const versionOf = (row: VersionRow): StoredVersion => ({
  id: row.id,
  before: settingsOf(row.before_json),
  after: settingsOf(row.after_json),
  callId: row.call_id,
  createdAt: row.created_at,
  undoneAt: row.undone_at,
  ...(row.area !== null && row.from_score !== null && row.to_score !== null
    ? { kept: { area: row.area as JudgeArea, from: row.from_score, to: row.to_score } }
    : {}),
});

const proposalOf = (row: ProposalRow): StoredProposal => ({
  id: row.id,
  callId: row.call_id,
  createdAt: row.created_at,
  status: row.status,
  decidedAt: row.decided_at,
  version: row.version_id,
  change: {
    key: row.setting_key,
    kind: row.kind as AutoKind | 'protected',
    before: parsed(row.before_json),
    after: JSON.parse(row.after_json),
    why: row.why,
    area: row.area as JudgeArea,
    from: row.from_score,
    to: row.to_score,
  },
});

/** The next id of `prefix` in `table`: `v1`, `v2`, ... */
async function nextId(tx: Store, table: 'improve_versions' | 'improve_proposals', prefix: string): Promise<string> {
  const row = await tx.get<{ n: number }>(
    `select coalesce(max(cast(substr(id, ${prefix.length + 1}) as integer)), 0) + 1 as n from ${table}`,
  );
  return `${prefix}${row?.n ?? 1}`;
}

/**
 * The history and proposals over a receptionist's open store. `callId` is the call a run of the loop is for;
 * `by` says who the changes are recorded as made by.
 */
export function improveStore(store: ReceptionistStore, by: ImproveBy, callId?: string): ImproveStore {
  const audit = async (tx: Store, keys: readonly string[]) => {
    for (const key of keys) {
      await writeAudit(tx, {
        kind: SETTINGS_CHANGED,
        receptionistId: store.receptionistId,
        actor: by.actor,
        surface: by.via,
        via: by.via,
        ...(by.osUser ? { osUser: by.osUser } : {}),
        ...(by.confirmedVia ? { confirmedVia: by.confirmedVia } : {}),
        ...(by.client ? { client: by.client } : {}),
        ...(by.tokenId ? { tokenId: by.tokenId } : {}),
        key,
      });
    }
  };

  const live = async (tx: Store) => {
    const current = await readSettings(tx);
    if (!current.stored) throw new SettingsError('this receptionist has no stored settings yet; run settings show');
    return current.document;
  };

  /** Writes `changes` as one version inside `tx`. */
  const applyIn = async (
    tx: Store,
    changes: ImproveSettings,
    forCall: string | undefined,
    kept: KeptChange | undefined,
  ): Promise<ImproveVersion> => {
    for (const key of Object.keys(changes)) {
      if (!isImproveSettingKey(key)) throw new SettingsError(`${key} is not a setting the improvement loop changes`);
    }
    const document = await live(tx);
    const now = improveSettingsIn(document);
    const before = Object.fromEntries(Object.keys(changes).map((key) => [key, now[key]]));
    await writeSettings(tx, withImproveSettings(document, changes));
    await audit(tx, Object.keys(changes));
    const id = await nextId(tx, 'improve_versions', 'v');
    await tx.run(
      `insert into improve_versions (id, seq, call_id, created_at, before_json, after_json, area, from_score, to_score)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        Number(id.slice(1)),
        forCall ?? null,
        new Date().toISOString(),
        storedValues(before),
        storedValues(changes),
        kept?.area ?? null,
        kept?.from ?? null,
        kept?.to ?? null,
      ],
    );
    return { id, before, after: structuredClone(changes), ...(kept === undefined ? {} : { kept: { ...kept } }) };
  };

  return {
    async read() {
      return improveSettingsIn((await readSettings(store)).document);
    },

    apply: (changes, kept) => store.transaction((tx) => applyIn(tx, changes, callId, kept)),

    undo: (id) =>
      store.transaction(async (tx) => {
        const row = await tx.get<VersionRow>('select * from improve_versions where id = ?', [id]);
        if (row === undefined) throw new ImproveUndoError(`There is no applied change ${id}.`);
        if (row.undone_at !== null) throw new ImproveUndoError(`${id} is already undone.`);
        const version = versionOf(row);
        const document = await live(tx);
        const now = improveSettingsIn(document);
        const changed = Object.keys(version.after).filter((key) => !same(now[key], version.after[key]));
        if (changed.length > 0) {
          throw new ImproveUndoError(`${changed.join(', ')} changed again after ${id}; undo the later change first.`);
        }
        const restored = Object.fromEntries(Object.keys(version.after).map((key) => [key, version.before[key]]));
        const next = withImproveSettings(document, restored);
        await writeSettings(tx, next);
        await audit(tx, Object.keys(restored));
        await tx.run('update improve_versions set undone_at = ? where id = ?', [new Date().toISOString(), id]);
        return improveSettingsIn(next);
      }),

    proposals: {
      add: (proposal) =>
        store.transaction(async (tx) => {
          const { change } = proposal;
          const id = await nextId(tx, 'improve_proposals', 'p');
          await tx.run(
            `insert into improve_proposals
               (id, call_id, created_at, setting_key, kind, before_json, after_json, why, area, from_score, to_score)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              callId ?? null,
              new Date().toISOString(),
              change.key,
              change.kind,
              json(change.before),
              JSON.stringify(change.after),
              change.why,
              change.area,
              change.from,
              change.to,
            ],
          );
          return id;
        }),

      async list(status) {
        const rows =
          status === undefined
            ? await store.all<ProposalRow>('select * from improve_proposals order by created_at, id')
            : await store.all<ProposalRow>('select * from improve_proposals where status = ? order by created_at, id', [
                status,
              ]);
        return rows.map(proposalOf);
      },

      async get(id) {
        const row = await store.get<ProposalRow>('select * from improve_proposals where id = ?', [id]);
        return row === undefined ? undefined : proposalOf(row);
      },

      accept: (id) =>
        store.transaction(async (tx) => {
          const row = await tx.get<ProposalRow>('select * from improve_proposals where id = ?', [id]);
          if (row === undefined) return { ok: false as const, reason: `There is no proposal ${id}.` };
          if (row.status !== 'pending') return { ok: false as const, reason: `${id} is already ${row.status}.` };
          const proposal = proposalOf(row);
          const now = improveSettingsIn(await live(tx));
          const decidedAt = new Date().toISOString();
          if (!same(now[proposal.change.key], proposal.change.before)) {
            await tx.run("update improve_proposals set status = 'stale', decided_at = ? where id = ?", [decidedAt, id]);
            return {
              ok: false as const,
              reason: `${proposal.change.key} changed since ${id} was drafted; run calls improve again.`,
            };
          }
          const { area, from, to } = proposal.change;
          const version = await applyIn(
            tx,
            { [proposal.change.key]: proposal.change.after },
            row.call_id ?? undefined,
            {
              area,
              from,
              to,
            },
          );
          await tx.run(
            "update improve_proposals set status = 'accepted', decided_at = ?, version_id = ? where id = ?",
            [decidedAt, version.id, id],
          );
          return { ok: true as const, version };
        }),
    },

    async options() {
      return improveOf((await readSettings(store)).document);
    },

    async versions() {
      return (await store.all<VersionRow>('select * from improve_versions order by seq')).map(versionOf);
    },
  };
}
