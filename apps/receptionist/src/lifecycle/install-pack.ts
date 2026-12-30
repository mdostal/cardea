// Moving a whole install (PANT-2886): `cardea where pack` writes everything one install knows into one folder, and
// `cardea where unpack` makes an install of it somewhere else, and back again. Each receptionist travels as its
// ordinary backup (backup-restore.ts), so what a backup leaves out is left out here too: no key and no meeting link.
// Beside them goes a copy of the registry, for what belongs to the install and not to one receptionist: names,
// assistants, who answers which number, desk rules, the value policy and the install settings.
//
// Two copies never answer the same number. Packing to move ends with this install parked (settings/standing.ts); a copy
// made with `keep` leaves this one answering, and then the unpacked one leaves the numbers alone.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { INSTALL_SCOPE, type Registry } from '@cardea/conversation';
import { z } from 'zod';
import { GOOGLE_INSTALL } from '../adapters/calendar/google/install.js';
import { libraryRoot } from '../character/library.js';
import { version } from '../core/version.js';
import type { HomePath } from '../home/resolve.js';
import type { AuditActor } from '../log/audit.js';
import type { OperationVia } from '../operations/types.js';
import { operatorBedsRoot } from '../room-sound/clips.js';
import { ARRIVED_KEYS, arriveSettings, HELD_KEY, heldNumbers, MOVED_KEY, movedAway } from '../settings/standing.js';
import { INSTALL_DIR } from '../store/install-memory-store.js';
import { listMigrations, migrate } from '../store/migrate.js';
import { moveReceptionistsRoot, removeReceptionistsRoot, type Slug } from '../store/slug.js';
import { openStore, type Store } from '../store/sqlite.js';
import {
  INSTANCE_DB,
  openSystemStore,
  REGISTRY_APPLICATION_ID,
  REGISTRY_MIGRATIONS,
  SETUP_INCOMPLETE,
} from '../store/system-store.js';
import { backupReceptionist, restoreReceptionist } from './backup-restore.js';
import { assertUnderHomeBackups, copyTreeNoSymlinks, isInsideGitWorkTree } from './paths.js';

export const PACK_FILE = 'install.json';
const PACK_REGISTRY = 'registry.db';
const PACK_LIBRARY = 'characters';
const PACK_ROOM_SOUND = 'room-sound';
/** Where the databases an unpack replaced are kept, below the home. */
export const SET_ASIDE = 'set-aside';

const keySchema = z.strictObject({
  receptionist: z.string(),
  adapter: z.string().max(100),
  name: z.string().max(100),
});
/** The name of a key this install held; never its value. */
export type KeyName = z.infer<typeof keySchema>;
export const keyNames = z.array(keySchema);

/** Sign-ins of the whole install. They belong to no adapter, so the registry does not name them (PANT-4235). */
const INSTALL_SIGN_INS = [
  { adapter: GOOGLE_INSTALL, name: 'CLIENT_SECRET' },
  { adapter: GOOGLE_INSTALL, name: 'REFRESH_TOKEN' },
] as const;

const packSchema = z.strictObject({
  format: z.literal(1),
  cardeaVersion: z.string(),
  createdAt: z.string(),
  instanceId: z.uuid(),
  /** True when the install this came from stopped answering before it was packed. */
  moved: z.boolean(),
  receptionists: z.array(z.strictObject({ slug: z.string(), folder: z.string().regex(/^[A-Za-z0-9_-]+$/) })).min(1),
  /** Receptionists that were not finished or were being removed, and so stayed behind. */
  left: z.array(z.string()),
  keys: keyNames,
});
export type InstallPack = z.infer<typeof packSchema>;

export class InstallMoveError extends Error {
  override name = 'InstallMoveError';
}

/** Registry tables that stay where they are: each one with its reason. Every other table travels. */
export const STAYS: Readonly<Record<string, string>> = {
  meta: 'the identity of the install comes with the caller memory of the first receptionist',
  schema_migrations: 'the build at the other end writes its own',
  receptionists: 'written by the restore of each receptionist; its names are copied onto that row',
  install_settings: 'copied key by key: what belongs to one machine stays (LOCAL_SETTING)',
  approvals: 'a request waits for a person at the machine it was made on',
  approval_secrets: 'secret values never travel',
};

/** Install settings that describe the machine and not the install. */
export const LOCAL_SETTING =
  /^(?:public_base_url|public_address\..*|tunnel\..*|operator_address\..*|update\..*|storage_.*|where\..*|numbers\.held|meeting_seat_mb|phone_calls_at_once|max_concurrent_meetings)$/;

const stampOf = (now: Date) => now.toISOString().replace(/[:.]/g, '-');

async function copyRegistry(home: HomePath, dest: string): Promise<void> {
  const live = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    if (!live.vacuumInto) throw new InstallMoveError('The registry cannot be copied on this machine.');
    await live.vacuumInto(dest);
  } finally {
    await live.close();
  }
  chmodSync(dest, 0o600);
  const copy = await openStore(dest, { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await copy.run('delete from approval_secrets');
    await copy.run('delete from approvals');
  } finally {
    await copy.close();
  }
}

export interface PackInput {
  to: string;
  moved: boolean;
  via: OperationVia;
  registry?: Registry;
  /** Whether this install holds a value for a key of one receptionist. */
  holdsKey?(key: { slug: string; adapterId: string; name: string }): Promise<boolean>;
  now?: Date;
}

/** Writes the whole install into `<to>/cardea-install-<time>/`. It changes nothing here: for a move the caller stops it first. */
export async function packInstall(home: HomePath, input: PackInput): Promise<{ folder: string; pack: InstallPack }> {
  const now = input.now ?? new Date();
  let parent = resolve(input.to);
  if (input.via !== 'cli') {
    const check = assertUnderHomeBackups(home, input.to, { createRoot: true });
    if (!check.ok) throw new InstallMoveError(check.reason);
    parent = check.resolved;
  }
  if (isInsideGitWorkTree(parent)) {
    throw new InstallMoveError('Choose a folder outside a git repository: the copy holds callers’ data.');
  }
  const system = await openSystemStore(home);
  const instanceId = system.instanceId;
  const rows = await system.listReceptionists().finally(() => system.close());
  const going = rows.filter((row) => row.state !== 'removing' && row.lastError !== SETUP_INCOMPLETE);
  if (going.length === 0) throw new InstallMoveError('This install has no receptionist to move.');

  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const folder = join(parent, `cardea-install-${stampOf(now)}`);
  mkdirSync(folder, { mode: 0o700 });
  try {
    await copyRegistry(home, join(folder, PACK_REGISTRY));
    if (existsSync(libraryRoot(home))) copyTreeNoSymlinks(libraryRoot(home), join(folder, PACK_LIBRARY));
    if (existsSync(operatorBedsRoot(home))) copyTreeNoSymlinks(operatorBedsRoot(home), join(folder, PACK_ROOM_SOUND));
    const packed: { slug: string; folder: string }[] = [];
    const keys: KeyName[] = [];
    for (const { slug } of going) {
      const done = await backupReceptionist(home, {
        slug,
        to: folder,
        via: 'cli',
        now,
        ...(input.registry === undefined ? {} : { adapterRegistry: input.registry }),
      });
      if (!done.ok) throw new InstallMoveError(done.reason);
      packed.push({ slug, folder: basename(done.backupDir) });
      for (const adapter of input.registry?.capabilities.flatMap((c) => input.registry?.byCapability(c) ?? []) ?? []) {
        for (const { name } of adapter.secrets) {
          if (await input.holdsKey?.({ slug, adapterId: adapter.id, name })) {
            keys.push({ receptionist: slug, adapter: adapter.id, name });
          }
        }
      }
    }
    for (const { adapter, name } of INSTALL_SIGN_INS) {
      if (await input.holdsKey?.({ slug: INSTALL_SCOPE, adapterId: adapter, name })) {
        keys.push({ receptionist: INSTALL_SCOPE, adapter, name });
      }
    }
    const pack: InstallPack = {
      format: 1,
      cardeaVersion: version,
      createdAt: now.toISOString(),
      instanceId,
      moved: input.moved,
      receptionists: packed,
      left: rows.filter((row) => !going.includes(row)).map((row) => row.slug),
      keys,
    };
    writeFileSync(join(folder, PACK_FILE), `${JSON.stringify(pack, null, 2)}\n`, { mode: 0o600 });
    return { folder, pack };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

function realFolder(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new InstallMoveError(`${path} is not a folder written by cardea where pack.`);
}

export function readPack(folder: string): InstallPack {
  realFolder(folder);
  let pack: InstallPack;
  try {
    pack = packSchema.parse(JSON.parse(readFileSync(join(folder, PACK_FILE), 'utf8')));
  } catch {
    throw new InstallMoveError(`${folder} has no usable ${PACK_FILE}: give the folder cardea where pack named.`);
  }
  for (const one of pack.receptionists) realFolder(join(folder, one.folder));
  return pack;
}

interface Before {
  /** Settings of this machine, kept through the unpack. */
  local: Record<string, string>;
  hadReceptionists: boolean;
}

/** Refuses a home whose receptionists would be lost, and reads what stays with this machine. */
async function lookBefore(home: HomePath, pack: InstallPack): Promise<Before> {
  if (!existsSync(join(home, INSTANCE_DB))) return { local: {}, hadReceptionists: false };
  const system = await openSystemStore(home);
  try {
    const stored = await system.installSettings();
    const hadReceptionists = (await system.listReceptionists()).length > 0;
    if (hadReceptionists && (movedAway(stored) === undefined || system.instanceId !== pack.instanceId)) {
      throw new InstallMoveError(
        'This install has receptionists of its own, so nothing was changed. Unpack on a machine with none, or where this same install moved away from.',
      );
    }
    return {
      local: Object.fromEntries(Object.entries(stored).filter(([key]) => LOCAL_SETTING.test(key))),
      hadReceptionists,
    };
  } finally {
    await system.close();
  }
}

const REPLACED = [INSTANCE_DB, `${INSTANCE_DB}-wal`, `${INSTANCE_DB}-shm`, INSTALL_DIR, PACK_LIBRARY, PACK_ROOM_SOUND];

/** Removes `dir` unless something is in it. */
function removeEmptyDir(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // Not there, or not empty.
  }
}

function moveEntries(from: string, to: string): void {
  for (const name of REPLACED) {
    if (existsSync(join(from, name))) renameSync(join(from, name), join(to, name));
  }
  moveReceptionistsRoot(from, to);
}

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function columnsOf(store: Store, table: string): Promise<string[]> {
  return (await store.all<{ name: string }>(`pragma table_info(${quoted(table)})`)).map((row) => row.name);
}

/** Every table of the registry, from the database itself. */
export async function registryTables(store: Store): Promise<string[]> {
  const rows = await store.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
  );
  return rows.map((row) => row.name);
}

/** Copies what belongs to the install from the packed registry into the one the restores just made. */
async function copyInstallTables(
  home: HomePath,
  from: string,
  local: Record<string, string>,
  { moved, keys }: InstallPack,
): Promise<(readonly [string, string])[]> {
  const source = await openStore(from, { applicationId: REGISTRY_APPLICATION_ID });
  const target = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    const here = await target.all<{ id: string }>('select id from receptionists');
    const marks = here.map(() => '?').join(', ');
    const ids = here.map((row) => row.id);
    // Rows of a receptionist that stayed behind go with it (the foreign keys cascade).
    await source.run(`delete from receptionists where id not in (${marks})`, ids);
    const tables = (await registryTables(source)).filter((table) => !Object.hasOwn(STAYS, table));
    await target.transaction(async (tx) => {
      await tx.exec('pragma defer_foreign_keys = on');
      for (const table of tables) {
        const columns = (await columnsOf(tx, table)).map(quoted);
        const names = columns.join(', ');
        // The audit keeps both histories; every other table is the packed one.
        const audit = table === 'system_audit';
        if (!audit) await tx.run(`delete from ${quoted(table)}`);
        const insert = `insert ${audit ? 'or ignore ' : ''}into ${quoted(table)} (${names}) values (${columns.map(() => '?').join(', ')})`;
        for (const row of await source.all<Record<string, unknown>>(`select ${names} from ${quoted(table)}`)) {
          await tx.run(insert, Object.values(row));
        }
      }
      for (const row of await source.all<{ id: string; operator_name: string | null; job: string | null }>(
        'select id, operator_name, job from receptionists',
      )) {
        await tx.run('update receptionists set operator_name = ?, job = ? where id = ?', [
          row.operator_name,
          row.job,
          row.id,
        ]);
      }
      // Nothing is connected here until the phone company has this machine's address.
      await tx.run('update phone_lines set bound = 0, problem = null');
    });
    const settings = await source.all<{ key: string; value: string }>('select key, value from install_settings');
    // Numbers that were not this install's to answer do not become so by moving it.
    const held = moved ? [...heldNumbers(Object.fromEntries(settings.map(({ key, value }) => [key, value])))] : ids;
    return [
      ...settings.filter(({ key }) => !LOCAL_SETTING.test(key)).map(({ key, value }) => [key, value] as const),
      ...Object.entries(local),
      [MOVED_KEY, ''] as const,
      [HELD_KEY, JSON.stringify(held)] as const,
      [ARRIVED_KEYS, JSON.stringify(keys)] as const,
    ];
  } finally {
    await source.close();
    await target.close();
  }
}

export interface Unpacked {
  receptionists: Slug[];
  left: string[];
  keys: KeyName[];
  /** False when the numbers stay with the other copy until a person says it stopped. */
  answers: boolean;
  /** Where the databases this home had before are kept, when it had any receptionists. */
  setAside?: string;
}

/** Makes `home` the install in `from`. The caller has stopped the service. On failure the home is as it was. */
export async function unpackInstall(
  home: HomePath,
  input: { from: string; via: OperationVia; actor: AuditActor; now?: Date },
): Promise<Unpacked> {
  let from = resolve(input.from);
  if (input.via !== 'cli') {
    const check = assertUnderHomeBackups(home, input.from);
    if (!check.ok) throw new InstallMoveError(check.reason);
    from = check.resolved;
  }
  const pack = readPack(from);
  const work = mkdtempSync(join(home, '.unpack-'));
  const aside = join(home, SET_ASIDE, stampOf(input.now ?? new Date()));
  try {
    const registry = join(work, PACK_REGISTRY);
    copyFileSync(join(from, PACK_REGISTRY), registry);
    chmodSync(registry, 0o600);
    const copy = await openStore(registry, { applicationId: REGISTRY_APPLICATION_ID });
    try {
      const newest = listMigrations(REGISTRY_MIGRATIONS).at(-1)?.version ?? '';
      const has = await copy.get<{ v: string | null }>('select max(version) v from schema_migrations');
      if ((has?.v ?? '') > newest) {
        throw new InstallMoveError('This folder was packed by a newer Cardea. Update Cardea here first, then unpack.');
      }
      await migrate(copy, REGISTRY_MIGRATIONS);
    } finally {
      await copy.close();
    }
    const before = await lookBefore(home, pack);
    mkdirSync(aside, { recursive: true, mode: 0o700 });
    moveEntries(home, aside);
    try {
      const slugs: Slug[] = [];
      for (const one of pack.receptionists) {
        const restored = await restoreReceptionist(home, {
          from: join(from, one.folder),
          via: 'cli',
          actor: input.actor,
        });
        if (!restored.ok) throw new InstallMoveError(restored.reason);
        slugs.push(restored.slug);
      }
      // The whole library, over the characters the single restores adopted from their own copies.
      if (existsSync(join(from, PACK_LIBRARY))) copyTreeNoSymlinks(join(from, PACK_LIBRARY), libraryRoot(home));
      const beds = join(from, PACK_ROOM_SOUND);
      if (existsSync(beds)) copyTreeNoSymlinks(beds, operatorBedsRoot(home));
      const settings = await copyInstallTables(home, registry, before.local, pack);
      await arriveSettings(home, settings, input.via);
      if (!before.hadReceptionists) rmSync(aside, { recursive: true, force: true });
      return {
        receptionists: slugs,
        left: pack.left,
        keys: pack.keys,
        answers: pack.moved,
        ...(before.hadReceptionists ? { setAside: aside } : {}),
      };
    } catch (error) {
      for (const name of REPLACED) rmSync(join(home, name), { recursive: true, force: true });
      removeReceptionistsRoot(home);
      moveEntries(aside, home);
      throw error;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
    // Left only when it holds the databases of before.
    for (const dir of [aside, dirname(aside)]) removeEmptyDir(dir);
  }
}
