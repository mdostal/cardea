// `receptionist.backup` and `receptionist.restore` (M5-11, M5.78, M5.79).
// Uses SQLite `VACUUM INTO` for a consistent snapshot while the service is running.
// Never copies `secrets.env` or any secret value.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { Registry } from '@cardea/conversation';
import { z } from 'zod';
import {
  adoptIntoLibrary,
  libraryDirOf,
  RECEPTIONIST_CHARACTER_FILE,
  readCharacterDir,
  receptionistCharacterId,
  setReceptionistCharacter,
} from '../character/library.js';
import { ENV_FILE_NAME } from '../character/voice.js';
import { version } from '../core/version.js';
import type { HomePath } from '../home/resolve.js';
import type { AuditActor } from '../log/audit.js';
import { newOpaqueId } from '../log/audit.js';
import { deleteAllTargets } from '../meetings/store.js';
import type { OperationVia } from '../operations/types.js';
import { clearMail } from '../outgoing/mailboxes.js';
import { clipFileName, clipsFor, listRoomSoundClips, operatorClipsDir } from '../room-sound/clips.js';
import { ROOM_SOUND_KINDS } from '../room-sound/kinds.js';
import { roomSoundOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { holdNumbers } from '../settings/standing.js';
import { listMigrations, migrate } from '../store/migrate.js';
import {
  openReceptionistStore,
  RECEPTIONIST_APPLICATION_ID,
  RECEPTIONIST_DB,
  RECEPTIONIST_MIGRATIONS,
} from '../store/receptionist-store.js';
import {
  containedReceptionistDir,
  containedWorkDir,
  ensureReceptionistsRoot,
  makeReceptionistDirExclusive,
  parseSlug,
  removeReceptionistDir,
  type Slug,
} from '../store/slug.js';
import { openStore } from '../store/sqlite.js';
import { openSystemStore } from '../store/system-store.js';
import { MEMORY_SNAPSHOT, originalDeskId, publishMemory, snapshotMemory, stageMemory } from './memory-snapshot.js';
import { assertUnderHomeBackups, copyTreeNoSymlinks, isInsideGitWorkTree } from './paths.js';
import { buildErasureStatement, type ErasureStatement } from './statement.js';

/** The operator's own beds inside a backup of one receptionist. */
const ROOM_SOUND_DIR = 'room-sound';
export const MANIFEST_FILE = 'manifest.json';
export const RESTORED_PENDING_DOCTOR = 'restored_pending_doctor';

export const backupManifestSchema = z.strictObject({
  cardeaVersion: z.string(),
  slug: z.string(),
  createdAt: z.string(),
  schemaVersion: z.string(),
  rowCounts: z.record(z.string(), z.number().int().nonnegative()),
  adapterIds: z.array(z.string()),
  requiredSecrets: z.array(z.string()),
  installMemory: z.literal(true).optional(),
  excluded: z.array(z.string()),
});

export type BackupManifest = z.infer<typeof backupManifestSchema>;

export type BackupResult =
  | {
      ok: true;
      slug: Slug;
      backupDir: string;
      manifest: BackupManifest;
      statement: ErasureStatement;
    }
  | { ok: false; reason: string };

export type RestoreResult =
  | {
      ok: true;
      slug: Slug;
      state: 'blocked';
      requiredSecrets: readonly string[];
      next: string;
    }
  | { ok: false; reason: string };

const DB_FILES_SKIP = new Set<string>([
  RECEPTIONIST_DB,
  `${RECEPTIONIST_DB}-wal`,
  `${RECEPTIONIST_DB}-shm`,
  'secrets.env',
  ENV_FILE_NAME,
  MEMORY_SNAPSHOT,
  `${MEMORY_SNAPSHOT}-wal`,
  `${MEMORY_SNAPSHOT}-shm`,
  `${MEMORY_SNAPSHOT}-journal`,
]);

function formatTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Collects adapter ids and required secret names for a receptionist from its settings + adapter registry. */
async function collectAdapterMetadata(
  store: Awaited<ReturnType<typeof openReceptionistStore>>,
  adapterRegistry?: Registry,
): Promise<{ adapterIds: string[]; requiredSecrets: string[] }> {
  const adapterIds: string[] = [];
  const secretSet = new Set<string>();
  try {
    const { document } = await readSettings(store);
    const adapters = document.adapters as
      | Record<string, { id?: string | null } | string | null | undefined>
      | undefined;
    if (adapters && typeof adapters === 'object') {
      for (const value of Object.values(adapters)) {
        const id = typeof value === 'string' ? value : value && typeof value === 'object' ? value.id : undefined;
        if (typeof id === 'string' && id.length > 0) {
          adapterIds.push(id);
          if (adapterRegistry) {
            const desc = adapterRegistry.get(id);
            if (desc?.secrets) {
              for (const spec of desc.secrets) {
                secretSet.add(`${id}:${spec.name}`);
              }
            }
          }
        }
      }
    }
  } catch {
    // Settings may not be seeded yet; return empty lists.
  }
  return {
    adapterIds: [...new Set(adapterIds)].sort(),
    requiredSecrets: [...secretSet].sort(),
  };
}

/** Counts rows in every user table of a SQLite store. */
async function collectRowCounts(store: Awaited<ReturnType<typeof openStore>>): Promise<Record<string, number>> {
  const tables = await store.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    // Table names come from sqlite_master; quote safely.
    const quoted = `"${name.replace(/"/g, '""')}"`;
    const row = await store.get<{ n: number }>(`select count(*) as n from ${quoted}`);
    counts[name] = Number(row?.n ?? 0);
  }
  return counts;
}

/**
 * Backs up one receptionist to `<to>/<slug>-<timestamp>/` (mode 0700).
 * Uses `VACUUM INTO` for a consistent database copy while the service is running.
 * Never copies `secrets.env` or any secret value.
 */
export async function backupReceptionist(
  home: HomePath,
  input: {
    slug: Slug;
    to: string;
    via: OperationVia;
    adapterRegistry?: Registry;
    now?: Date;
    receptionistOnly?: boolean;
  },
): Promise<BackupResult> {
  const parsed = parseSlug(input.slug);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const slug = parsed.slug;

  let targetParent = resolve(input.to);
  if (input.via === 'api' || input.via === 'mcp') {
    const check = assertUnderHomeBackups(home, input.to, { createRoot: true });
    if (!check.ok) return check;
    targetParent = check.resolved;
  }

  if (isInsideGitWorkTree(targetParent)) {
    return {
      ok: false,
      reason: `Refusing to write a backup inside a git work tree (${targetParent}); choose a directory outside any git repository.`,
    };
  }

  const sys = await openSystemStore(home);
  try {
    const row = await sys.getReceptionist(slug);
    if (row === undefined) {
      return { ok: false, reason: `No receptionist ${slug}; check cardea receptionist list.` };
    }
    const dirCheck = containedReceptionistDir(home, slug, { mustExist: true });
    if (!dirCheck.ok) return { ok: false, reason: dirCheck.reason };

    mkdirSync(targetParent, { recursive: true, mode: 0o700 });
    const stamp = formatTimestamp(input.now ?? new Date());
    const backupDir = join(targetParent, `${slug}-${stamp}`);
    if (existsSync(backupDir)) {
      return {
        ok: false,
        reason: `Backup target ${backupDir} already exists; choose another directory or wait a moment.`,
      };
    }
    mkdirSync(backupDir, { recursive: false, mode: 0o700 });
    chmodSync(backupDir, 0o700);

    const store = await openReceptionistStore(home, slug, sys);
    try {
      const dbDest = join(backupDir, RECEPTIONIST_DB);
      if (!store.vacuumInto) throw new Error('store does not support vacuumInto');
      await store.vacuumInto(dbDest);
      chmodSync(dbDest, 0o600);

      // Copy adapter directories and local recordings (skip DB files, WAL/SHM, secrets.env, symlinks).
      copyTreeNoSymlinks(dirCheck.dir, backupDir, { skipNames: DB_FILES_SKIP });
      // PANT-3378: the character its own assistant wears lives in the install's library; the backup carries a
      // copy in the old place, and restore adopts it back into the library of the install it lands in.
      backupWornCharacter(home, slug, backupDir);
      await backupRoomSounds(home, store, backupDir);

      if (!input.receptionistOnly) await snapshotMemory(backupDir, store, sys);

      // Compute manifest from the copied DB so rowCounts match the snapshot exactly.
      const copyStore = await openStore(dbDest, { applicationId: RECEPTIONIST_APPLICATION_ID });
      let rowCounts: Record<string, number>;
      let schemaVersion = '0000';
      let providerRecordingsCount = 0;
      try {
        // Nothing here is encrypted at rest, so no meeting link or dial-in code goes into the copy.
        // What is taken out is overwritten, or its words would stay in the free pages of the file.
        await copyStore.exec('pragma secure_delete = on');
        await deleteAllTargets(copyStore);
        await clearMail(copyStore);
        rowCounts = await collectRowCounts(copyStore);
        const mig = await copyStore.get<{ v: string | null }>('select max(version) as v from schema_migrations');
        schemaVersion = mig?.v ?? '0000';
        const recRow = await copyStore.get<{ n: number }>(
          "select count(*) as n from calls where audio_recording_id is not null and audio_recording_id != ''",
        );
        providerRecordingsCount = Number(recRow?.n ?? 0);
      } finally {
        await copyStore.close();
      }

      const { adapterIds, requiredSecrets } = await collectAdapterMetadata(store, input.adapterRegistry);
      const manifest: BackupManifest = {
        cardeaVersion: version,
        ...(!input.receptionistOnly ? { installMemory: true as const } : {}),
        slug,
        createdAt: (input.now ?? new Date()).toISOString(),
        schemaVersion,
        rowCounts,
        adapterIds,
        requiredSecrets,
        excluded: [
          'secrets.env',
          'secret values',
          'meeting links and dial-in codes',
          'previews of your mail',
          'external memory data',
          'provider-held recordings',
          'phone number rentals',
          'log files',
        ],
      };

      const manifestPath = join(backupDir, MANIFEST_FILE);
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

      const statement = buildErasureStatement({
        slug,
        providerRecordingsCount,
        secretsPurged: [],
        secretsKept: requiredSecrets,
      });

      return { ok: true, slug, backupDir, manifest, statement };
    } catch (error) {
      rmSync(backupDir, { recursive: true, force: true });
      throw error;
    } finally {
      await store.close();
    }
  } finally {
    await sys.close();
  }
}

/**
 * Restores a receptionist from a backup directory.
 * Refuses a backup made by a newer schema, runs migrations forward, and leaves the receptionist
 * `blocked` until `cardea doctor` passes (secrets are not in the backup).
 */
export async function restoreReceptionist(
  home: HomePath,
  input: {
    from: string;
    asSlug?: Slug;
    via: OperationVia;
    actor: AuditActor;
  },
): Promise<RestoreResult> {
  let sourceDir = resolve(input.from);
  if (input.via === 'api' || input.via === 'mcp') {
    const check = assertUnderHomeBackups(home, input.from);
    if (!check.ok) return check;
    sourceDir = check.resolved;
  }

  if (!existsSync(sourceDir)) {
    return { ok: false, reason: `Backup directory ${sourceDir} does not exist.` };
  }
  const srcStat = lstatSync(sourceDir);
  if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) {
    return { ok: false, reason: `Backup source ${sourceDir} is not a real directory.` };
  }

  const manifestPath = join(sourceDir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    return { ok: false, reason: `Backup directory ${sourceDir} is missing ${MANIFEST_FILE}.` };
  }

  let manifest: BackupManifest;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest = backupManifestSchema.parse(raw);
  } catch (error) {
    return { ok: false, reason: `Invalid ${MANIFEST_FILE} in ${sourceDir}: ${(error as Error).message}` };
  }

  // Check schema version against shipped migrations.
  const shipped = listMigrations(RECEPTIONIST_MIGRATIONS);
  const maxShipped = shipped[shipped.length - 1]?.version ?? '0000';
  if (manifest.schemaVersion > maxShipped) {
    return {
      ok: false,
      reason: `Backup was made by a newer schema version (${manifest.schemaVersion} > ${maxShipped}); upgrade Cardea before restoring.`,
    };
  }

  const srcDb = join(sourceDir, RECEPTIONIST_DB);
  if (!existsSync(srcDb) || lstatSync(srcDb).isSymbolicLink()) {
    return { ok: false, reason: `Backup directory ${sourceDir} is missing ${RECEPTIONIST_DB}.` };
  }

  const slugInput = input.asSlug ?? manifest.slug;
  const parsedSlug = parseSlug(slugInput);
  if (!parsedSlug.ok) return { ok: false, reason: parsedSlug.reason };
  const slug = parsedSlug.slug;

  const rootReady = ensureReceptionistsRoot(home);
  if (!rootReady.ok) return { ok: false, reason: rootReady.reason };

  const sys = await openSystemStore(home);
  try {
    if ((await sys.getReceptionist(slug)) !== undefined) {
      return {
        ok: false,
        reason: `Receptionist ${slug} already exists; pass --as <new-slug> to restore under a free slug.`,
      };
    }

    const finalDirCheck = containedReceptionistDir(home, slug);
    if (!finalDirCheck.ok) return { ok: false, reason: finalDirCheck.reason };
    if (existsSync(finalDirCheck.dir)) {
      return { ok: false, reason: `Directory for ${slug} already exists; choose another slug.` };
    }

    const workDirCheck = containedWorkDir(home, slug);
    if (!workDirCheck.ok) return { ok: false, reason: workDirCheck.reason };
    const made = makeReceptionistDirExclusive(workDirCheck.dir);
    if (!made.ok) return { ok: false, reason: made.reason };

    const recover = manifest.installMemory && !input.asSlug && (await sys.listReceptionists()).length === 0;
    let published: string | undefined;
    let renamed = false;
    let registered = false;
    let held = false;
    try {
      const dstDb = join(workDirCheck.dir, RECEPTIONIST_DB);
      copyFileSync(srcDb, dstDb);
      chmodSync(dstDb, 0o600);

      // Copy adapter directories and local recordings (never secrets.env, never manifest.json).
      const skip = new Set<string>([...DB_FILES_SKIP, MANIFEST_FILE]);
      for (const name of readdirSync(sourceDir).sort()) {
        if (skip.has(name)) continue;
        const srcEntry = join(sourceDir, name);
        const dstEntry = join(workDirCheck.dir, name);
        const st = lstatSync(srcEntry);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          copyTreeNoSymlinks(srcEntry, dstEntry);
        } else if (st.isFile()) {
          copyFileSync(srcEntry, dstEntry);
        }
      }

      // Open restored DB, update instance_id and receptionist_id, run migrations forward.
      const store = await openStore(dstDb, { applicationId: RECEPTIONIST_APPLICATION_ID });
      let brand = slug as string;
      let blurb = '';
      try {
        await migrate(store, RECEPTIONIST_MIGRATIONS);
        const recovery = recover ? await stageMemory(sourceDir, workDirCheck.dir, store) : undefined;
        const instanceId = recovery?.instanceId ?? sys.instanceId;
        const original = manifest.installMemory && !input.asSlug ? await originalDeskId(store, instanceId) : undefined;
        const newReceptionistId = original ?? newOpaqueId();
        const knownHere = (await sys.listSystemAudit()).some((row) => row.receptionistId === newReceptionistId);
        await store.transaction(async (tx) => {
          await tx.run(
            "insert into meta (key, value) values ('receptionist_id', ?) on conflict (key) do update set value = excluded.value",
            [newReceptionistId],
          );
          await tx.run(
            "insert into meta (key, value) values ('instance_id', ?) on conflict (key) do update set value = excluded.value",
            [instanceId],
          );
        });
        const profile = await store.get<{ brand: string; blurb: string }>(
          'select brand, blurb from profile where singleton = 1',
        );
        if (profile) {
          brand = profile.brand;
          blurb = profile.blurb;
        }

        if (recovery) published = publishMemory(home, recovery.path);
        renameSync(workDirCheck.dir, finalDirCheck.dir);
        renamed = true;
        restoreWornCharacter(home, slug);
        restoreRoomSounds(home, slug);
        await sys.registerReceptionist(store, {
          id: newReceptionistId,
          slug,
          brand,
          blurb,
          actor: input.actor,
          pending: true,
          ...(recovery ? { recovery } : {}),
        });
        registered = true;
        await sys.setReceptionistState(newReceptionistId, 'blocked', RESTORED_PENDING_DOCTOR);
        // Where the copy came from may still answer its number (PANT-2886); one removed here before cannot.
        if (!knownHere && (await hasNumber(store))) {
          held = true;
          await holdNumbers(sys, newReceptionistId, input.via);
        }
      } finally {
        await store.close();
      }

      return {
        ok: true,
        slug,
        state: 'blocked',
        requiredSecrets: manifest.requiredSecrets,
        next: held
          ? 'cardea doctor; then, once no other copy answers its phone number, cardea where answer'
          : 'cardea doctor',
      };
    } catch (error) {
      if (!registered && published) rmSync(published, { force: true });
      if (!registered) removeReceptionistDir(renamed ? finalDirCheck.dir : workDirCheck.dir);
      throw error;
    }
  } finally {
    await sys.close();
  }
}

/** Whether a restored receptionist holds a phone number. */
async function hasNumber(store: Parameters<typeof readSettings>[0]): Promise<boolean> {
  const { adapters } = (await readSettings(store)).document;
  const numbers = adapters.numbers?.settings as { e164?: unknown } | undefined;
  const channel = adapters.channel?.settings as { numberE164?: unknown } | undefined;
  return Boolean(numbers?.e164 ?? channel?.numberE164);
}

/** Copies the library character a receptionist's own assistant wears into `<backup>/character/`. */
function backupWornCharacter(home: HomePath, slug: Slug, backupDir: string): void {
  rmSync(join(backupDir, RECEPTIONIST_CHARACTER_FILE), { force: true });
  const id = receptionistCharacterId(home, slug);
  if (id === null || !existsSync(libraryDirOf(home, id))) return;
  const dest = join(backupDir, 'character');
  rmSync(dest, { recursive: true, force: true });
  copyTreeNoSymlinks(libraryDirOf(home, id), dest);
}

/**
 * Adopts a restored `receptionists/<slug>/character/` into the library (an identical one is kept once) and
 * points the receptionist's own assistant at it. A pointer to a character this library does not hold is dropped.
 */
function restoreWornCharacter(home: HomePath, slug: Slug): void {
  const legacy = join(containedReceptionistDirOrThrow(home, slug), 'character');
  if (existsSync(legacy)) {
    const character = readCharacterDir(legacy, null);
    setReceptionistCharacter(
      home,
      slug,
      character === null ? null : adoptIntoLibrary(home, legacy, character.source.adapter === 'default'),
    );
    rmSync(legacy, { recursive: true, force: true });
    return;
  }
  const id = receptionistCharacterId(home, slug);
  if (id !== null && !existsSync(libraryDirOf(home, id))) setReceptionistCharacter(home, slug, null);
}

/** The operator's own beds a receptionist can play, which live in the install, in `<backup>/room-sound/<kind>/`. */
async function backupRoomSounds(
  home: HomePath,
  store: Parameters<typeof readSettings>[0],
  backupDir: string,
): Promise<void> {
  const settings = roomSoundOf((await readSettings(store)).document);
  const { choice, kinds } = settings;
  const heard = choice === 'none' ? [] : choice === 'random' ? kinds : [choice];
  // Each clip has a name of its own within its kind, also where two folders of old names are one kind now.
  for (const clip of heard.flatMap((kind) => clipsFor(home, settings, kind))) {
    if (clip.source !== 'operator') continue;
    const dir = join(backupDir, ROOM_SOUND_DIR, clip.kind);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(clip.path, join(dir, clip.name));
    chmodSync(join(dir, clip.name), 0o600);
  }
}

/** Moves the beds of a restored receptionist into the install; one this install has under the same name stays. */
function restoreRoomSounds(home: HomePath, slug: Slug): void {
  const carried = join(containedReceptionistDirOrThrow(home, slug), ROOM_SOUND_DIR);
  if (!existsSync(carried)) return;
  for (const kind of ROOM_SOUND_KINDS) {
    const from = join(carried, kind);
    if (!existsSync(from)) continue;
    const to = operatorClipsDir(home, kind);
    mkdirSync(to, { recursive: true, mode: 0o700 });
    const here = listRoomSoundClips(home).filter((clip) => clip.kind === kind && clip.source === 'operator');
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const at = join(to, entry.name);
      if (!entry.isFile() || entry.name !== clipFileName(entry.name) || existsSync(at)) continue;
      if (here.some((clip) => clip.name === entry.name)) continue;
      copyFileSync(join(from, entry.name), at);
      chmodSync(at, 0o600);
    }
  }
  rmSync(carried, { recursive: true, force: true });
}

function containedReceptionistDirOrThrow(home: HomePath, slug: Slug): string {
  const dir = containedReceptionistDir(home, slug);
  if (!dir.ok) throw new Error(dir.reason);
  return dir.dir;
}
