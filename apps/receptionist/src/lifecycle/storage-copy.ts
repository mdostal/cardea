// Scheduled copy of backups and recordings to an install-level `StorageAdapter` (D59, S8.32).
// Live SQLite files stay on this machine; only consistent snapshots (`VACUUM INTO`) and
// recording files are copied to the storage adapter. Never copies `secrets.env`.
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Registry } from '@cardea/conversation';
import type { StorageAdapter } from '../contracts/storage.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir } from '../store/slug.js';
import { openStore } from '../store/sqlite.js';
import { INSTANCE_DB, openSystemStore } from '../store/system-store.js';
import { backupReceptionist } from './backup-restore.js';

const SKIP_FILES = new Set<string>(['secrets.env']);

function formatStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function collectRegularFiles(rootDir: string, currentDir = rootDir, out: string[] = []): string[] {
  if (!existsSync(currentDir)) return out;
  for (const name of readdirSync(currentDir).sort()) {
    if (SKIP_FILES.has(name)) continue;
    const full = join(currentDir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      collectRegularFiles(rootDir, full, out);
    } else if (stat.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export interface StorageCopyResult {
  ok: true;
  stamp: string;
  backupsCopied: number;
  recordingsCopied: number;
  receptionists: string[];
  /** The snapshot the cycle was sent as, for an adapter that commits (`storage.restic`). */
  snapshot?: string;
}

/**
 * Copies a consistent snapshot of `instance.db`, every receptionist's backup (via `VACUUM INTO`),
 * and every receptionist's local recordings directory to `storage`.
 * Live SQLite files remain on this machine; `secrets.env` is never copied.
 */
export async function copyInstallToStorage(
  home: HomePath,
  storage: StorageAdapter,
  opts?: { now?: Date; adapterRegistry?: Registry },
): Promise<StorageCopyResult> {
  if (storage.instanceId !== undefined) {
    const registry = await openSystemStore(home);
    try {
      if (storage.instanceId !== registry.instanceId) throw new Error('Storage folder belongs to another install.');
    } finally {
      await registry.close();
    }
  }
  const now = opts?.now ?? new Date();
  const stamp = formatStamp(now);
  const scratch = mkdtempSync(join(tmpdir(), 'cardea-storage-copy-'));
  let backupsCopied = 0;
  let recordingsCopied = 0;
  const receptionists: string[] = [];

  try {
    // 1. Snapshot instance.db using VACUUM INTO.
    const instanceDbPath = join(home, INSTANCE_DB);
    if (existsSync(instanceDbPath)) {
      const sysDb = await openStore(instanceDbPath);
      try {
        const dest = join(scratch, INSTANCE_DB);
        if (!sysDb.vacuumInto) throw new Error('store does not support vacuumInto');
        await sysDb.vacuumInto(dest);
        await storage.put(`backups/${stamp}/${INSTANCE_DB}`, new Uint8Array(readFileSync(dest)));
        backupsCopied++;
      } finally {
        await sysDb.close();
      }
    }

    // 2. List all receptionists and copy their backups and recordings.
    const sys = await openSystemStore(home);
    let rows: Awaited<ReturnType<typeof sys.listReceptionists>>;
    try {
      rows = await sys.listReceptionists();
    } finally {
      await sys.close();
    }

    for (const row of rows) {
      receptionists.push(row.slug);
      const backupOut = await backupReceptionist(home, {
        slug: row.slug,
        to: scratch,
        via: 'cli',
        now,
        ...(opts?.adapterRegistry ? { adapterRegistry: opts.adapterRegistry } : {}),
      });
      if (!backupOut.ok) {
        throw new Error(`Backup failed for ${row.slug}: ${backupOut.reason}`);
      }
      for (const file of collectRegularFiles(backupOut.backupDir)) {
        const rel = relative(backupOut.backupDir, file).split(sep).join('/');
        await storage.put(`backups/${stamp}/${row.slug}/${rel}`, new Uint8Array(readFileSync(file)));
        backupsCopied++;
      }

      const dirCheck = containedReceptionistDir(home, row.slug, { mustExist: true });
      if (dirCheck.ok) {
        const recordingsDir = join(dirCheck.dir, 'recordings');
        if (existsSync(recordingsDir) && !lstatSync(recordingsDir).isSymbolicLink()) {
          for (const file of collectRegularFiles(recordingsDir)) {
            const rel = relative(recordingsDir, file).split(sep).join('/');
            await storage.put(`recordings/${row.slug}/${rel}`, new Uint8Array(readFileSync(file)));
            recordingsCopied++;
          }
        }
      }
    }

    // An adapter that stages files sends them now, as one snapshot.
    const committed = await storage.commit?.();
    return {
      ok: true,
      stamp,
      backupsCopied,
      recordingsCopied,
      receptionists,
      ...(committed === undefined ? {} : { snapshot: committed.snapshot }),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface StorageCopySchedule {
  /** Runs one copy cycle immediately. */
  runNow(): Promise<StorageCopyResult>;
  /** Stops the scheduled timer. */
  stop(): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Milliseconds from `now` to the next `hour`:00 local time (today when still ahead, else tomorrow). */
export function msUntilHour(now: Date, hour: number): number {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Starts the nightly copy: the first at `hour`:00 local time (03:00 by default), then once a day.
 * A cycle still running when the next is due is not overlapped. The timers never keep the process alive.
 */
export function startNightlyStorageCopy(opts: {
  home: HomePath;
  /** Opens the install storage adapter for one cycle; it is disposed after the cycle. */
  open: () => Promise<StorageAdapter>;
  hour?: number;
  now?: () => Date;
  adapterRegistry?: Registry;
  /** Read before each scheduled cycle: false skips it (no storage adapter chosen yet). Defaults to true. */
  due?: () => Promise<boolean>;
  onDone?: (result: StorageCopyResult) => void;
  onError?: (error: unknown) => void;
}): StorageCopySchedule {
  let running: Promise<StorageCopyResult> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  const runNow = (): Promise<StorageCopyResult> => {
    running ??= (async () => {
      const storage = await opts.open();
      try {
        return await copyInstallToStorage(opts.home, storage, {
          ...(opts.adapterRegistry ? { adapterRegistry: opts.adapterRegistry } : {}),
        });
      } finally {
        await storage.dispose?.();
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
  const cycle = () => {
    if (running !== undefined) return;
    (opts.due ?? (async () => true))()
      .then((due) => (due ? runNow().then((result) => opts.onDone?.(result)) : undefined))
      .catch((error: unknown) => opts.onError?.(error));
  };
  const first = setTimeout(
    () => {
      cycle();
      interval = setInterval(cycle, DAY_MS);
      interval.unref();
    },
    msUntilHour((opts.now ?? (() => new Date()))(), opts.hour ?? 3),
  );
  first.unref();
  return {
    runNow,
    stop() {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    },
  };
}

/**
 * Starts a periodic schedule that copies backups and recordings to `storage` every `intervalMs`.
 * Call `stop()` when shutting down.
 */
export function startStorageCopySchedule(opts: {
  home: HomePath;
  storage: StorageAdapter;
  intervalMs: number;
  adapterRegistry?: Registry;
  onError?: (error: unknown) => void;
}): StorageCopySchedule {
  let running = false;
  const runNow = async (): Promise<StorageCopyResult> => {
    return copyInstallToStorage(opts.home, opts.storage, {
      ...(opts.adapterRegistry ? { adapterRegistry: opts.adapterRegistry } : {}),
    });
  };

  const timer = setInterval(() => {
    if (running) return;
    running = true;
    runNow()
      .catch((error) => opts.onError?.(error))
      .finally(() => {
        running = false;
      });
  }, opts.intervalMs);
  timer.unref();

  return {
    runNow,
    stop() {
      clearInterval(timer);
    },
  };
}
