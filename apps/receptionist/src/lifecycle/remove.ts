// `receptionist.remove` (M5-11, M5.80-M5.84).
// Order:
//   1. Optional backup (`--backup-to`)
//   2. Set state `removing` in registry (refuses new conversations)
//   3. Drain live sessions up to `drainSeconds` (default 60s; `--now` ends immediately). The running
//      service holds them, so the operation asks it (lifecycle/service-drain.ts); with no service
//      running there are none.
//   4. Remove route bindings and stop adapters; then check that every call that was live has its
//      record in the file, and report the ones that do not (`callsNotKept`)
//   5. Erase its rows in the install contacts outbox (`<home>/install/memory.db`, secure_delete on),
//      then delete `<home>/receptionists/<slug>/` (contained, no symlinks)
//   6. Optionally purge unshared secrets (`--purge-secrets`; shared secrets are always kept)
//   7. Delete registry row and write tombstone (slug, time, counts) to `system_audit`
// Resumable: a crash after step 2 leaves state `removing`; running again finishes removal.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeSecretKey, type Registry } from '@cardea/conversation';
import { localSecretsPath } from '../adapters/secrets-local.js';
import { deleteForReceptionist } from '../contacts-outbox/store.js';
import type { HomePath } from '../home/resolve.js';
import type { OperationVia } from '../operations/types.js';
import { lines } from '../phone/lines.js';
import { readSettings } from '../settings/service.js';
import { INSTALL_DIR, INSTALL_MEMORY_DB, openInstallMemoryStore } from '../store/install-memory-store.js';
import { openReceptionistStore, RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_DB } from '../store/receptionist-store.js';
import { containedReceptionistDir, parseSlug, removeReceptionistDir, type Slug } from '../store/slug.js';
import { openStore } from '../store/sqlite.js';
import { openSystemStore, type SystemStore } from '../store/system-store.js';
import { backupReceptionist } from './backup-restore.js';
import { buildErasureStatement, type ErasureStatement } from './statement.js';

export interface RemovalCounts {
  calls: number;
  messages: number;
  turns: number;
  events: number;
}

export interface RemoveHooks {
  /** Called after `removing` state is committed in the registry. */
  onAfterMarkRemoving?: () => Promise<void> | void;
  /**
   * Drains live sessions for `slug` up to `timeoutMs` (0 when `--now`), then ends what is left. May
   * answer with the ids of the sessions that were live, whose records are then checked.
   */
  drainSessions?: (opts: {
    slug: Slug;
    timeoutMs: number;
    forceNow: boolean;
  }) => Promise<undefined | { sessions: readonly string[] }>;
  /** Stops adapters / closes open store handles for `slug` before deleting files. */
  stopAdapters?: (slug: Slug) => Promise<void>;
  /** Called right before deleting `<home>/receptionists/<slug>/` (test seam for crash injection). */
  onBeforeDeleteDir?: (dir: string) => Promise<void> | void;
}

export type RemoveResult =
  | {
      ok: true;
      slug: Slug;
      counts: RemovalCounts;
      providerRecordings: number;
      routeBindingsRemoved: number;
      /** Rows of this receptionist erased from the install contacts outbox. */
      contactProposalsRemoved: number;
      secretsPurged: string[];
      secretsKept: string[];
      /** Calls that were live when the removal began and left no record in the file before it was deleted. */
      callsNotKept: string[];
      backupDir?: string;
      statement: ErasureStatement;
    }
  | { ok: false; reason: string };

/** Reads row counts and provider recording count from `cardea.db` if it still exists. */
async function readCountsIfPresent(dir: string): Promise<{ counts: RemovalCounts; providerRecordings: number }> {
  const empty: RemovalCounts = { calls: 0, messages: 0, turns: 0, events: 0 };
  const dbPath = join(dir, RECEPTIONIST_DB);
  if (!existsSync(dbPath)) return { counts: empty, providerRecordings: 0 };
  try {
    if (lstatSync(dbPath).isSymbolicLink()) return { counts: empty, providerRecordings: 0 };
    const store = await openStore(dbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      const countOf = async (table: string): Promise<number> => {
        const exists = await store.get("select 1 as found from sqlite_master where type = 'table' and name = ?", [
          table,
        ]);
        if (!exists) return 0;
        const row = await store.get<{ n: number }>(`select count(*) as n from ${table}`);
        return Number(row?.n ?? 0);
      };
      const calls = await countOf('calls');
      const messages = await countOf('messages');
      const turns = await countOf('call_turns');
      const events = await countOf('call_events');
      let providerRecordings = 0;
      if (calls > 0) {
        const rec = await store.get<{ n: number }>(
          "select count(*) as n from calls where audio_recording_id is not null and audio_recording_id != ''",
        );
        providerRecordings = Number(rec?.n ?? 0);
      }
      return { counts: { calls, messages, turns, events }, providerRecordings };
    } finally {
      await store.close();
    }
  } catch {
    return { counts: empty, providerRecordings: 0 };
  }
}

/** The ids among `sessions` with no row in `calls`; all of them when the file cannot be read. */
async function sessionsWithoutRecord(dir: string, sessions: readonly string[]): Promise<string[]> {
  if (sessions.length === 0) return [];
  const dbPath = join(dir, RECEPTIONIST_DB);
  try {
    if (lstatSync(dbPath).isSymbolicLink()) return [...sessions];
    const store = await openStore(dbPath, { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      const missing: string[] = [];
      for (const id of sessions) {
        if (!(await store.get('select 1 as found from calls where id = ?', [id]))) missing.push(id);
      }
      return missing;
    } finally {
      await store.close();
    }
  } catch {
    return [...sessions];
  }
}

/**
 * Erases the receptionist's rows in the install contacts outbox. No install memory file means no rows;
 * the file is never created here.
 */
async function eraseOutboxRows(home: HomePath, sys: SystemStore, receptionistId: string): Promise<number> {
  const dbPath = join(home, INSTALL_DIR, INSTALL_MEMORY_DB);
  if (!existsSync(dbPath)) return 0;
  const memory = await openInstallMemoryStore(home, { instanceId: sys.instanceId });
  try {
    return await deleteForReceptionist(memory, receptionistId);
  } finally {
    await memory.close();
  }
}

/** Extracts adapter IDs configured in a receptionist's settings, or empty if unreadable. */
async function readAdapterIds(home: HomePath, slug: Slug, sys: SystemStore): Promise<string[]> {
  try {
    const store = await openReceptionistStore(home, slug, sys);
    try {
      const { document } = await readSettings(store);
      const adapters = document.adapters as
        | Record<string, { id?: string | null } | string | null | undefined>
        | undefined;
      if (!adapters || typeof adapters !== 'object') return [];
      const ids: string[] = [];
      for (const value of Object.values(adapters)) {
        const id = typeof value === 'string' ? value : value && typeof value === 'object' ? value.id : undefined;
        if (typeof id === 'string' && id.length > 0) ids.push(id);
      }
      return [...new Set(ids)];
    } finally {
      await store.close();
    }
  } catch {
    return [];
  }
}

/** Parses `KEY=...` names from `<home>/secrets.env` without ever returning values. */
function readSecretKeyNames(home: HomePath): string[] {
  const path = localSecretsPath(home);
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8');
  const keys: string[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) keys.push(trimmed.slice(0, eq).trim());
  }
  return keys;
}

/** Removes exact keys from `<home>/secrets.env` atomically (mode 0600), preserving all other lines. */
function deleteSecretKeys(home: HomePath, keysToDelete: ReadonlySet<string>): void {
  if (keysToDelete.size === 0) return;
  const path = localSecretsPath(home);
  if (!existsSync(path)) return;
  const raw = readFileSync(path, 'utf8');
  const keptLines = raw.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return true;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return true;
    const key = trimmed.slice(0, eq).trim();
    return !keysToDelete.has(key);
  });
  const tmp = `${path}.tmp-${randomBytes(6).toString('hex')}`;
  writeFileSync(tmp, keptLines.join('\n'), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/**
 * Classifies secrets in `<home>/secrets.env` used by `slug`:
 * - Receptionist-scoped keys for `slug` (`CARDEA_<SLUG>_...`) are unshared.
 * - Install-scoped keys (`CARDEA__INSTALL_...` or `encodeSecretKey({ scope: '_install', ... })`)
 *   for adapters used by `slug` are unshared ONLY if no other receptionist uses that adapter;
 *   otherwise they are shared and always kept.
 */
async function classifySecretsForRemoval(
  home: HomePath,
  slug: Slug,
  sys: SystemStore,
  adapterRegistry?: Registry,
): Promise<{ unshared: string[]; shared: string[] }> {
  const existingKeys = new Set(readSecretKeyNames(home));
  if (existingKeys.size === 0) return { unshared: [], shared: [] };

  const targetAdapters = await readAdapterIds(home, slug, sys);
  const otherRows = (await sys.listReceptionists()).filter((r) => r.slug !== slug);
  const otherAdapters = new Set<string>();
  for (const other of otherRows) {
    for (const id of await readAdapterIds(home, other.slug, sys)) {
      otherAdapters.add(id);
    }
  }

  const unshared = new Set<string>();
  const shared = new Set<string>();

  // 1. Any key explicitly scoped to this slug's prefix in secrets.env is unshared.
  const slugPrefix = `CARDEA_${slug.toUpperCase().replace(/-/g, '_')}_`;
  for (const key of existingKeys) {
    if (key.startsWith(slugPrefix)) unshared.add(key);
  }

  // 2. Adapter-declared secrets (both receptionist-scoped and install-scoped).
  if (adapterRegistry) {
    for (const adapterId of targetAdapters) {
      const desc = adapterRegistry.get(adapterId);
      if (!desc?.secrets) continue;
      for (const spec of desc.secrets) {
        const recKey = encodeSecretKey({ scope: slug, adapterId, name: spec.name });
        if (existingKeys.has(recKey)) unshared.add(recKey);
        const installKey = encodeSecretKey({ scope: '_install', adapterId, name: spec.name });
        if (existingKeys.has(installKey)) {
          if (otherAdapters.has(adapterId)) {
            shared.add(installKey);
          } else {
            unshared.add(installKey);
          }
        }
      }
    }
  }

  return {
    unshared: [...unshared].sort(),
    shared: [...shared].sort(),
  };
}

/**
 * Removes a receptionist safely while the service is running.
 * Resumable if interrupted after `removing` state is set.
 */
export async function removeReceptionist(
  home: HomePath,
  input: {
    slug: Slug;
    via: OperationVia;
    backupTo?: string;
    now?: boolean;
    drainSeconds?: number;
    purgeSecrets?: boolean;
    adapterRegistry?: Registry;
    hooks?: RemoveHooks;
  },
): Promise<RemoveResult> {
  const parsed = parseSlug(input.slug);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const slug = parsed.slug;

  const sys = await openSystemStore(home);
  try {
    const row = await sys.getReceptionist(slug);
    if (row === undefined) {
      return { ok: false, reason: `No receptionist ${slug}; check cardea receptionist list.` };
    }

    const dirCheck = containedReceptionistDir(home, slug, { mustExist: false });
    if (!dirCheck.ok) return { ok: false, reason: dirCheck.reason };

    // Its phone company account may hold numbers that others answer; they would go silent with its keys (PANT-3521).
    const moved = (await lines(home)).filter((line) => line.account === slug && line.target !== slug);
    if (moved.length > 0 && row.state !== 'removing') {
      const named = moved.map((line) => `${line.number} (${line.target})`).join(', ');
      return {
        ok: false,
        reason: `${slug} holds the phone company account of ${named}. Let those numbers go first with cardea numbers release.`,
      };
    }

    // Read counts and classify secrets before deleting anything.
    let { counts, providerRecordings } = await readCountsIfPresent(dirCheck.dir);
    const { unshared, shared } = await classifySecretsForRemoval(home, slug, sys, input.adapterRegistry);

    // Optional backup first (only if DB still exists).
    let backupDir: string | undefined;
    if (input.backupTo !== undefined && existsSync(join(dirCheck.dir, RECEPTIONIST_DB))) {
      const backup = await backupReceptionist(home, {
        slug,
        to: input.backupTo,
        via: input.via,
        ...(input.adapterRegistry ? { adapterRegistry: input.adapterRegistry } : {}),
      });
      if (!backup.ok) return backup;
      backupDir = backup.backupDir;
    }

    // 1. Mark state `removing` in the registry (idempotent on resume).
    if (row.state !== 'removing') {
      await sys.setReceptionistState(row.id, 'removing', null);
    }
    await input.hooks?.onAfterMarkRemoving?.();

    // 2. Drain live sessions (default 60s, or 0 when --now).
    const timeoutMs = input.now ? 0 : (input.drainSeconds ?? 60) * 1000;
    const drained = await input.hooks?.drainSessions?.({ slug, timeoutMs, forceNow: Boolean(input.now) });

    // 3. Remove route bindings and stop adapters.
    const routeBindingsRemoved = await sys.deleteRouteBindings(row.id);
    if (input.hooks?.stopAdapters) {
      await input.hooks.stopAdapters(slug);
    }
    // The calls that just ended wrote their records; count them, and name any that did not. Counted even
    // when no session is named: a call can end before the service was first asked what is live.
    const sessions = drained?.sessions ?? [];
    const callsNotKept = await sessionsWithoutRecord(dirCheck.dir, sessions);
    ({ counts, providerRecordings } = await readCountsIfPresent(dirCheck.dir));

    // 4. Erase its contact proposals in the install outbox (PANT-3070), after the calls have ended so
    //    none is added behind the delete, then delete `<home>/receptionists/<slug>/` (contained, no symlinks).
    const contactProposalsRemoved = await eraseOutboxRows(home, sys, row.id);
    await input.hooks?.onBeforeDeleteDir?.(dirCheck.dir);
    const removed = removeReceptionistDir(dirCheck.dir);
    if (!removed.ok) return { ok: false, reason: removed.reason };

    // 5. Handle secrets (`--purge-secrets`).
    let secretsPurged: string[] = [];
    let secretsKept: string[] = [];
    if (input.purgeSecrets) {
      deleteSecretKeys(home, new Set(unshared));
      secretsPurged = unshared;
      secretsKept = shared;
    } else {
      secretsPurged = [];
      secretsKept = [...unshared, ...shared].sort();
    }

    // 6. Delete registry row and write tombstone to `system_audit`.
    await sys.recordReceptionistRemoved({
      id: row.id,
      slug,
      counts,
      via: input.via,
    });

    const statement = buildErasureStatement({
      slug,
      providerRecordingsCount: providerRecordings,
      contactProposalsRemoved,
      secretsPurged,
      secretsKept,
    });

    return {
      ok: true,
      slug,
      counts,
      providerRecordings,
      routeBindingsRemoved,
      contactProposalsRemoved,
      secretsPurged,
      secretsKept,
      callsNotKept,
      ...(backupDir !== undefined ? { backupDir } : {}),
      statement,
    };
  } finally {
    await sys.close();
  }
}
