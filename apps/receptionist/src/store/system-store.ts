// The registry, `<home>/instance.db`: which receptionists exist, their state, the instance id and
// the install-level audit. It never opens a receptionist's file; receptionist-store.ts does that.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forgetInRegistry, type PersonInRegistry } from '../data-handling/registry-person.js';
import {
  type AuditActor,
  type AuditSurface,
  type InstallAuditKind,
  newOpaqueId,
  RECEPTIONIST_REMOVED,
  recordReceptionistCreated,
  type SystemAuditKind,
  UNFINISHED_RECEPTIONIST_REMOVED,
  writeSystemAudit,
} from '../log/audit.js';
import { type NoteClaims, noteClaims } from '../meetings/notes-claims.js';
import { type WaysLive, waysLive } from '../meetings/ways-live.js';
import { type OutgoingSends, outgoingSends } from '../outgoing/sends.js';
import { REMOVED_PROVIDER } from '../tunnel/port.js';
import { ensureContactSalt } from './contact-salt.js';
import { migrate } from './migrate.js';
import { type HomePath, parseSlug, type Slug } from './slug.js';
import { openStore, type Store, StoreOpenError } from './sqlite.js';

const LINK_PROVIDER_KEY = 'tunnel.provider';
const LINK_ADDRESS_KEY = 'public_base_url';

/**
 * Before 0.1.3 an install could use a free web address that changed at every start, and `public_base_url`
 * held the address of its last start. That link is not part of Cardea any more (D264), so this address leads
 * nowhere. It is never handed out: every reader sees an install with no public address. The stored choice
 * stays, which is how the install is told to choose a fixed address.
 */
export function withoutAddressOfRemovedLink(stored: Record<string, string>): Record<string, string> {
  if (stored[LINK_PROVIDER_KEY] !== REMOVED_PROVIDER || stored[LINK_ADDRESS_KEY] === undefined) return stored;
  const { [LINK_ADDRESS_KEY]: _last, ...rest } = stored;
  return rest;
}

export const INSTANCE_DB = 'instance.db';

/** `pragma application_id` of instance.db ("CRG1"); a different file at that path fails the open. */
export const REGISTRY_APPLICATION_ID = 0x43524731;

/** The registry migrations, next to this module in `src/` and, after `build`, in `dist/`. */
export const REGISTRY_MIGRATIONS = (() => {
  try {
    return fileURLToPath(new URL('./migrations/registry/', import.meta.url));
  } catch {
    return '';
  }
})();

export type ReceptionistState = 'ready' | 'blocked' | 'removing';

/**
 * The `last_error` of a receptionist whose setup has not finished: its registry row is written but
 * its secrets are not all stored yet. It stays `blocked` until setup completes or is rolled back.
 */
export const SETUP_INCOMPLETE = 'setup_incomplete';

/**
 * The `last_error` of every receptionist of an install that moved somewhere else (PANT-2886). It stays
 * `blocked`, whatever opens or checks it, until a person says this install answers again.
 */
export const MOVED_AWAY = 'moved_away';

export interface ReceptionistRow {
  id: string;
  slug: Slug;
  brand: string;
  blurb: string;
  state: ReceptionistState;
  lastError: string | null;
  createdAt: string;
}

export interface SystemAuditEntry {
  id: string;
  kind: SystemAuditKind;
  at: string;
  receptionistId: string | null;
  /** Set on `install_setting_changed` rows only: the key that changed, never its value. */
  settingKey?: string;
  surface?: string;
  osUser?: string;
  /** Set on `receptionist_removed` tombstone rows only. */
  receptionistSlug?: string;
  removedCounts?: { calls: number; messages: number; turns: number; events: number };
}

/** One row of `route_bindings`, with the slug of the receptionist it belongs to. */
export interface RouteBindingRow {
  routeId: string;
  receptionistId: string;
  slug: Slug;
  adapterId: string;
  createdAt: string;
}

import type { PublicEntry } from '@cardea/conversation/public';
export interface SystemStore {
  syncPublic(owner: string, rows: readonly PublicEntry[]): Promise<void>;
  publicEntries(owner: string): Promise<PublicEntry[]>;
  readonly home: HomePath;
  /** Generated on the first open and stored in the registry `meta`; every receptionist file carries it too. */
  readonly instanceId: string;
  /** Generated on the first open and stored in the registry `meta`; every receptionist of this install shares it (D58). */
  readonly contactSalt: string;
  /** Registry migrations this open applied (empty when the registry was already current). */
  readonly applied: readonly string[];
  listReceptionists(): Promise<ReceptionistRow[]>;
  getReceptionist(slug: Slug): Promise<ReceptionistRow | undefined>;
  /**
   * Records a receptionist whose file is already built and migrated: the `audit_log` row in its
   * file, then the registry row and the `system_audit` row in one registry transaction. With
   * `pending` the row starts `blocked` with `setup_incomplete`: setup still has secrets to store.
   */
  registerReceptionist(
    receptionist: Store,
    input: {
      id: string;
      slug: Slug;
      brand: string;
      blurb: string;
      actor: AuditActor;
      pending?: boolean;
      recovery?: { instanceId: string; contactSalt: string; shared: string };
    },
  ): Promise<void>;
  /**
   * Takes back a registration whose setup was rolled back: deletes the registry row and the
   * `system_audit` rows of that id in one transaction, so nothing of it remains.
   */
  removeReceptionist(id: string): Promise<void>;
  /**
   * Records a receptionist directory that was built by this instance but never registered (a crash
   * after the rename): the same rows as `registerReceptionist`, with the kind `receptionist_recovered`.
   */
  adoptReceptionist(
    receptionist: Store,
    input: { id: string; slug: Slug; brand: string; blurb: string; actor: AuditActor },
  ): Promise<void>;
  /** Changes the company or person a receptionist answers for (PANT-4260); its own file is changed first. */
  setBrand(id: string, brand: string): Promise<void>;
  /** Writes the `system_audit` row for a removed directory of a receptionist that was never registered. */
  recordUnfinishedRemoved(): Promise<void>;
  /** Sets `state` and `last_error`; a change of state also writes a `system_audit` row. */
  setReceptionistState(id: string, state: ReceptionistState, lastError: string | null): Promise<void>;
  /** Writes an install-level `system_audit` row: one that names no receptionist. */
  recordInstallAudit(kind: InstallAuditKind): Promise<void>;
  listSystemAudit(): Promise<SystemAuditEntry[]>;
  /** The stored install-level settings by key; the caller validates what it reads. */
  installSettings(): Promise<Record<string, string>>;
  /**
   * Stores one install-level setting and its `install_setting_changed` row in one transaction.
   * Returns false, writing nothing, when the stored value is already `value`.
   */
  setInstallSetting(key: string, value: string, by: { surface?: AuditSurface; osUser?: string }): Promise<boolean>;
  /**
   * The phone number that rings exactly this route id, with who holds and who answers it (PANT-3521). One whose
   * receptionist is being removed is still found, so its channel can answer busy while the last calls end.
   */
  phoneRoute(
    route: string,
  ): Promise<{ account: Slug; target: Slug | null; channel: string; number: string } | undefined>;
  /** The binding stored under exactly this route id, or `undefined`. Never matches a slug or a receptionist id. */
  findRouteBinding(routeId: string): Promise<RouteBindingRow | undefined>;
  /**
   * The binding of one receptionist and adapter: the existing one, or a new one under `routeId`.
   * Throws when no receptionist has that id.
   */
  ensureRouteBinding(input: { routeId: string; receptionistId: string; adapterId: string }): Promise<RouteBindingRow>;
  /**
   * Completes removal of a receptionist: deletes its route bindings and registry row, and writes
   * a `receptionist_removed` tombstone (slug, time, counts) to `system_audit` in one transaction.
   */
  recordReceptionistRemoved(input: {
    id: string;
    slug: Slug;
    counts: { calls: number; messages: number; turns: number; events: number };
    via?: AuditSurface;
  }): Promise<void>;
  /** Deletes all route bindings belonging to `receptionistId`; returns the number removed. */
  deleteRouteBindings(receptionistId: string): Promise<number>;
  /** Deletes the route binding of one adapter of `receptionistId` (a disconnected channel). */
  deleteRouteBinding(receptionistId: string, adapterId: string): Promise<number>;
  /** Lists all route bindings belonging to `receptionistId`. */
  listRouteBindings(receptionistId: string): Promise<RouteBindingRow[]>;
  /** Which receptionist takes notes in which of the operator's own meetings (PANT-4248). */
  readonly noteClaims: NoteClaims;
  /** Who is being written to right now, by any receptionist (s46-gate). */
  readonly outgoing: OutgoingSends;
  /** Which receptionist is in which meeting now, and by which way (s45-order). */
  readonly waysLive: WaysLive;
  /** Takes one person out of the install's own file; returns how many waiting changes went with them. */
  forgetPerson(person: PersonInRegistry): Promise<number>;
  close(): Promise<void>;
}

interface RawRow {
  id: string;
  slug: string;
  brand: string;
  blurb: string;
  state: ReceptionistState;
  last_error: string | null;
  created_at: string;
}

interface RawBinding {
  route_id: string;
  receptionist_id: string;
  slug: string;
  adapter_id: string;
  created_at: string;
}

const SELECT_BINDING =
  'select b.route_id, b.receptionist_id, r.slug, b.adapter_id, b.created_at from route_bindings b join receptionists r on r.id = b.receptionist_id';

function toBinding(raw: RawBinding): RouteBindingRow {
  const parsed = parseSlug(raw.slug);
  if (!parsed.ok) {
    throw new StoreOpenError('bad_registry_slug', `the registry holds an invalid slug (${parsed.reason})`);
  }
  return {
    routeId: raw.route_id,
    receptionistId: raw.receptionist_id,
    slug: parsed.slug,
    adapterId: raw.adapter_id,
    createdAt: raw.created_at,
  };
}

const SELECT_ROW = 'select id, slug, brand, blurb, state, last_error, created_at from receptionists';

// A registry read is a slug entry point: the stored slug goes through parseSlug again.
function toRow(raw: RawRow): ReceptionistRow {
  const parsed = parseSlug(raw.slug);
  if (!parsed.ok) {
    throw new StoreOpenError('bad_registry_slug', `the registry holds an invalid slug (${parsed.reason})`);
  }
  return {
    id: raw.id,
    slug: parsed.slug,
    brand: raw.brand,
    blurb: raw.blurb,
    state: raw.state,
    lastError: raw.last_error,
    createdAt: raw.created_at,
  };
}

/** The registry row of a receptionist: `ready`, or `blocked` with `setup_incomplete` while its setup is `pending`. */
async function insertRow(
  tx: Store,
  input: { id: string; slug: Slug; brand: string; blurb: string; pending?: boolean },
): Promise<void> {
  await tx.run(
    'insert into receptionists (id, slug, brand, blurb, state, last_error, created_at) values (?, ?, ?, ?, ?, ?, ?)',
    [
      input.id,
      input.slug,
      input.brand,
      input.blurb,
      input.pending === true ? 'blocked' : 'ready',
      input.pending === true ? SETUP_INCOMPLETE : null,
      new Date().toISOString(),
    ],
  );
}

/** Opens `<home>/instance.db`, creating and migrating it when needed. The home must already exist. */
export async function openSystemStore(home: HomePath, opts: { migrationsDir?: string } = {}): Promise<SystemStore> {
  let stat: ReturnType<typeof lstatSync> | undefined;
  try {
    stat = lstatSync(home);
  } catch {
    stat = undefined;
  }
  if (stat === undefined || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new StoreOpenError('bad_home', `${home} is not a directory; run cardea init to create the instance home`);
  }

  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  let instanceId: string;
  let contactSalt: string;
  let applied: string[];
  try {
    ({ applied } = await migrate(store, opts.migrationsDir ?? REGISTRY_MIGRATIONS));
    // Read first: this file is opened for every public request, and a write lock taken here would stop a
    // write of another connection of this process, which SQLite waits for without letting anything else run.
    const known = () => store.get<{ value: string }>("select value from meta where key = 'instance_id'");
    if ((await known()) === undefined) {
      await store.run("insert into meta (key, value) values ('instance_id', ?) on conflict (key) do nothing", [
        newOpaqueId(),
      ]);
    }
    instanceId = (await known())?.value ?? '';
    contactSalt = await ensureContactSalt(store);
  } catch (error) {
    await store.close();
    throw error;
  }

  const publicEntries = (owner: string) =>
    store.all<PublicEntry>(
      'select id, kind, title, body, updated_at from install_knowledge where owner = ? order by id',
      [owner],
    );
  return {
    publicEntries,
    async setBrand(id, brand) {
      await store.run('update receptionists set brand = ? where id = ?', [brand, id]);
    },
    async syncPublic(owner, rows) {
      if (JSON.stringify(await publicEntries(owner)) === JSON.stringify(rows)) return;
      await store.transaction(async (tx) => {
        await tx.run('delete from install_knowledge where owner = ?', [owner]);
        for (const row of rows)
          await tx.run("insert into install_knowledge values (?, 'public', ?, ?, ?, ?, ?)", [
            owner,
            row.id,
            row.kind,
            row.title,
            row.body,
            row.updated_at,
          ]);
      });
    },
    home,
    instanceId,
    contactSalt,
    applied,
    listReceptionists: async () =>
      (await store.all<RawRow>(`${SELECT_ROW} order by created_at, slug`)).map((raw) => toRow(raw)),
    getReceptionist: async (slug) => {
      const raw = await store.get<RawRow>(`${SELECT_ROW} where slug = ?`, [slug]);
      return raw === undefined ? undefined : toRow(raw);
    },
    registerReceptionist: (receptionist, input) =>
      recordReceptionistCreated(receptionist, store, { receptionistId: input.id, actor: input.actor }, async (tx) => {
        if (input.recovery) {
          if (await tx.get('select 1 from receptionists limit 1'))
            throw new Error('Recovery requires an empty registry.');
          await tx.run("update meta set value = ? where key = 'instance_id'", [input.recovery.instanceId]);
          await tx.run("update meta set value = ? where key = 'contact_salt'", [input.recovery.contactSalt]);
          await tx.run(
            "insert into install_settings (key,value,updated_at) values ('callers.shared_memory',?,?) on conflict(key) do update set value=excluded.value",
            [input.recovery.shared, new Date().toISOString()],
          );
        }
        await insertRow(tx, input);
      }),
    removeReceptionist: (id) =>
      store.transaction(async (tx) => {
        await tx.run('delete from system_audit where receptionist_id = ?', [id]);
        await tx.run('delete from receptionists where id = ?', [id]);
      }),
    adoptReceptionist: (receptionist, input) =>
      recordReceptionistCreated(
        receptionist,
        store,
        { receptionistId: input.id, actor: input.actor, kind: 'receptionist_recovered' },
        (tx) => insertRow(tx, input),
      ),
    recordUnfinishedRemoved: () => writeSystemAudit(store, { kind: UNFINISHED_RECEPTIONIST_REMOVED }),
    setReceptionistState: (id, state, lastError) =>
      store.transaction(async (tx) => {
        const before = await tx.get<{ state: ReceptionistState }>('select state from receptionists where id = ?', [id]);
        if (before === undefined) throw new Error(`no receptionist with id ${id} in the registry`);
        await tx.run('update receptionists set state = ?, last_error = ? where id = ?', [state, lastError, id]);
        if (before.state !== state) {
          const kind =
            state === 'blocked'
              ? 'receptionist_blocked'
              : state === 'removing'
                ? 'receptionist_removing'
                : 'receptionist_ready';
          await writeSystemAudit(tx, {
            kind,
            receptionistId: id,
          });
        }
      }),
    recordInstallAudit: (kind) => writeSystemAudit(store, { kind }),
    listSystemAudit: async () =>
      (
        await store.all<{
          id: string;
          kind: SystemAuditKind;
          at: string;
          receptionist_id: string | null;
          setting_key: string | null;
          surface: string | null;
          os_user: string | null;
          receptionist_slug: string | null;
          removed_calls: number | null;
          removed_messages: number | null;
          removed_turns: number | null;
          removed_events: number | null;
        }>(
          'select id, kind, at, receptionist_id, setting_key, surface, os_user, receptionist_slug, removed_calls, removed_messages, removed_turns, removed_events from system_audit order by at, rowid',
        )
      ).map((row) => ({
        id: row.id,
        kind: row.kind,
        at: row.at,
        receptionistId: row.receptionist_id,
        ...(row.setting_key === null ? {} : { settingKey: row.setting_key }),
        ...(row.surface === null ? {} : { surface: row.surface }),
        ...(row.os_user === null ? {} : { osUser: row.os_user }),
        ...(row.receptionist_slug === null ? {} : { receptionistSlug: row.receptionist_slug }),
        ...(row.removed_calls !== null &&
        row.removed_messages !== null &&
        row.removed_turns !== null &&
        row.removed_events !== null
          ? {
              removedCounts: {
                calls: row.removed_calls,
                messages: row.removed_messages,
                turns: row.removed_turns,
                events: row.removed_events,
              },
            }
          : {}),
      })),
    installSettings: async () =>
      withoutAddressOfRemovedLink(
        Object.fromEntries(
          (await store.all<{ key: string; value: string }>('select key, value from install_settings order by key')).map(
            (row) => [row.key, row.value],
          ),
        ),
      ),
    setInstallSetting: (key, value, by) =>
      store.transaction(async (tx) => {
        const before = await tx.get<{ value: string }>('select value from install_settings where key = ?', [key]);
        const audit = (changed: string) =>
          writeSystemAudit(tx, {
            kind: 'install_setting_changed',
            key: changed,
            ...(by.surface ? { surface: by.surface } : {}),
            ...(by.osUser ? { osUser: by.osUser } : {}),
          });
        // An install that leaves the removed changing link (D264) does not keep that link's last address, and
        // one that is given an address of its own while still set to it is set to that address.
        const link = await tx.get<{ value: string }>('select value from install_settings where key = ?', [
          LINK_PROVIDER_KEY,
        ]);
        const removed = link?.value === REMOVED_PROVIDER;
        if (removed && key === LINK_PROVIDER_KEY && value !== REMOVED_PROVIDER) {
          const dropped = await tx.run('delete from install_settings where key = ?', [LINK_ADDRESS_KEY]);
          if (dropped.changes > 0) await audit(LINK_ADDRESS_KEY);
        }
        if (removed && key === LINK_ADDRESS_KEY) {
          await tx.run('update install_settings set value = ?, updated_at = ? where key = ?', [
            'own_url',
            new Date().toISOString(),
            LINK_PROVIDER_KEY,
          ]);
          await audit(LINK_PROVIDER_KEY);
        } else if (before?.value === value) return false;
        await tx.run(
          `insert into install_settings (key, value, updated_at) values (?, ?, ?)
           on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
          [key, value, new Date().toISOString()],
        );
        await audit(key);
        return true;
      }),
    phoneRoute: async (route) =>
      store.get(
        `select a.slug account,t.slug target,l.channel,l.number from phone_lines l
 join receptionists a on a.id=l.account_id left join receptionists t on t.id=l.target_id and t.state in ('ready','removing') and a.state in ('ready','removing')
 where l.route=?`,
        [route],
      ),
    findRouteBinding: async (routeId) => {
      const raw = await store.get<RawBinding>(`${SELECT_BINDING} where b.route_id = ?`, [routeId]);
      return raw === undefined ? undefined : toBinding(raw);
    },
    async ensureRouteBinding({ routeId, receptionistId, adapterId }) {
      const bound = (on: Store) =>
        on.get<RawBinding>(`${SELECT_BINDING} where b.receptionist_id = ? and b.adapter_id = ?`, [
          receptionistId,
          adapterId,
        ]);
      const there = await bound(store);
      if (there !== undefined) return toBinding(there);
      return store.transaction(async (tx) => {
        const known = await tx.get('select 1 as found from receptionists where id = ?', [receptionistId]);
        if (known === undefined) throw new Error(`no receptionist with id ${receptionistId} in the registry`);
        await tx.run(
          'insert into route_bindings (route_id, receptionist_id, adapter_id, created_at) values (?, ?, ?, ?) on conflict (receptionist_id, adapter_id) do nothing',
          [routeId, receptionistId, adapterId, new Date().toISOString()],
        );
        const raw = await bound(tx);
        if (raw === undefined) throw new Error('the route binding was not stored');
        return toBinding(raw);
      });
    },
    recordReceptionistRemoved: ({ id, slug, counts, via }) =>
      store.transaction(async (tx) => {
        await tx.run('delete from route_bindings where receptionist_id = ?', [id]);
        await tx.run('delete from receptionists where id = ?', [id]);
        await writeSystemAudit(tx, {
          kind: RECEPTIONIST_REMOVED,
          receptionistId: id,
          receptionistSlug: slug,
          removedCalls: counts.calls,
          removedMessages: counts.messages,
          removedTurns: counts.turns,
          removedEvents: counts.events,
          ...(via !== undefined ? { via } : {}),
        });
      }),
    deleteRouteBindings: async (receptionistId) => {
      const result = await store.run('delete from route_bindings where receptionist_id = ?', [receptionistId]);
      return result.changes;
    },
    deleteRouteBinding: async (receptionistId, adapterId) => {
      const result = await store.run('delete from route_bindings where receptionist_id = ? and adapter_id = ?', [
        receptionistId,
        adapterId,
      ]);
      return result.changes;
    },
    listRouteBindings: async (receptionistId) =>
      (await store.all<RawBinding>(`${SELECT_BINDING} where b.receptionist_id = ?`, [receptionistId])).map((raw) =>
        toBinding(raw),
      ),
    noteClaims: noteClaims(store),
    outgoing: outgoingSends(store),
    waysLive: waysLive(store),
    forgetPerson: (person) => forgetInRegistry(store, person),
    close: () => store.close(),
  };
}
