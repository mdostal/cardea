// The functions behind the `storage` operations (PANT-2887): list the backups the install storage
// adapter holds, run a copy now, and connect `storage.restic`. Connecting is approval-required (D41):
// the repository password and bucket keys are typed by a person at the terminal, checked against the
// repository with restic, and only then stored with the repository and the adapter choice.
import type { Secret } from '@cardea/conversation';
import {
  checkResticRepository,
  createResticStorage,
  findResticBinary,
  RESTIC_SECRETS,
  type ResticRunner,
  spawnResticRunner,
  STORAGE_RESTIC_ID,
  storageRestic,
} from '../adapters/storage/restic.js';
import type { HomePath } from '../home/resolve.js';
import { copyInstallToStorage, type StorageCopyResult } from '../lifecycle/storage-copy.js';
import type { ChangeBy, StorageBackupsResult, StorageServices, TerminalSecretField } from '../operations/types.js';
import { openInstalledRegistry } from '../settings/install.js';
import { osUserName } from '../settings/service.js';
import { installStorageDir, installStorageSecrets, openInstallStorage } from './install-storage.js';

type Env = Readonly<Record<string, string | undefined>>;

const LABELS: Readonly<Record<string, string>> = {
  [RESTIC_SECRETS.password]: 'Repository password (keep a copy somewhere safe: without it no backup can be restored)',
  [RESTIC_SECRETS.accessKeyId]: 'Bucket key id (Backblaze B2: keyID)',
  [RESTIC_SECRETS.secretAccessKey]: 'Bucket secret key (Backblaze B2: applicationKey)',
};

/** The values typed at the terminal for `repository`: the password, plus the bucket keys for s3. */
export function resticSecretFields(repository: string): readonly TerminalSecretField[] {
  const check = checkResticRepository(repository.trim());
  const s3 = check.ok && check.kind === 's3';
  return [
    { name: RESTIC_SECRETS.password, label: LABELS[RESTIC_SECRETS.password] ?? '', required: true },
    ...(s3
      ? [
          { name: RESTIC_SECRETS.accessKeyId, label: LABELS[RESTIC_SECRETS.accessKeyId] ?? '', required: true },
          { name: RESTIC_SECRETS.secretAccessKey, label: LABELS[RESTIC_SECRETS.secretAccessKey] ?? '', required: true },
        ]
      : []),
  ];
}

export function createStorageServices(deps: {
  env: Env;
  /** Replaces the real restic in tests. */
  runner?: ResticRunner;
  copy?: (home: HomePath) => Promise<StorageCopyResult>;
}): StorageServices {
  const runnerFor = (): ResticRunner | undefined => {
    if (deps.runner !== undefined) return deps.runner;
    const binary = findResticBinary(deps.env);
    return binary === undefined ? undefined : spawnResticRunner(binary);
  };

  return {
    secretFields: resticSecretFields,

    async backups(home): Promise<StorageBackupsResult> {
      const { adapterId, storage } = await openInstallStorage(home, { env: deps.env });
      try {
        if (storage.snapshots !== undefined) {
          return { adapter: adapterId, backups: (await storage.snapshots()).map((s) => ({ id: s.id, time: s.time })) };
        }
        // A folder or this machine: one backup per stamp directory under backups/.
        const stamps = new Map<string, string>();
        for (const entry of await storage.list('backups/')) {
          const stamp = entry.key.split('/')[1];
          if (stamp === undefined) continue;
          const seen = stamps.get(stamp);
          if (seen === undefined || entry.updatedAt > seen) stamps.set(stamp, entry.updatedAt);
        }
        return {
          adapter: adapterId,
          backups: [...stamps].map(([id, time]) => ({ id, time })).sort((a, b) => (a.time < b.time ? 1 : -1)),
        };
      } finally {
        await storage.dispose?.();
      }
    },

    async backupNow(home) {
      if (deps.copy !== undefined) return deps.copy(home);
      const { storage } = await openInstallStorage(home, { env: deps.env });
      try {
        return await copyInstallToStorage(home, storage);
      } finally {
        await storage.dispose?.();
      }
    },

    async connect(home, { repository, secrets }, by: ChangeBy) {
      if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) {
        return {
          ok: false,
          reason: 'connecting backups needs a person to confirm it in an interactive terminal; nothing changed.',
        };
      }
      const trimmed = repository.trim();
      const check = checkResticRepository(trimmed);
      if (!check.ok) return { ok: false, reason: `${check.reason} Nothing changed.` };
      const typed = (name: string): Secret | undefined => {
        const value = secrets.get(name);
        return value !== undefined && value.reveal().length > 0 ? value : undefined;
      };
      const missing = resticSecretFields(trimmed).filter((field) => typed(field.name) === undefined);
      if (missing.length > 0) {
        return { ok: false, reason: `${missing.map((f) => f.name).join(', ')} must be typed; nothing changed.` };
      }
      const run = runnerFor();
      if (run === undefined) {
        return {
          ok: false,
          reason: 'restic is not installed on this machine (install it, or set CARDEA_RESTIC_BIN); nothing changed.',
        };
      }
      const registry = await openInstalledRegistry(home);
      try {
        const password = typed(RESTIC_SECRETS.password);
        const accessKeyId = typed(RESTIC_SECRETS.accessKeyId);
        const secretAccessKey = typed(RESTIC_SECRETS.secretAccessKey);
        if (password === undefined) return { ok: false, reason: 'PASSWORD must be typed; nothing changed.' };
        // Reach the repository with the typed values before anything is stored. A new repository is
        // created on the first backup; an existing one must open with this password.
        const probe = createResticStorage({
          dir: installStorageDir(home, STORAGE_RESTIC_ID),
          instanceId: registry.instanceId,
          repository: trimmed,
          credentials: {
            password: password.reveal(),
            ...(accessKeyId === undefined ? {} : { accessKeyId: accessKeyId.reveal() }),
            ...(secretAccessKey === undefined ? {} : { secretAccessKey: secretAccessKey.reveal() }),
          },
          run,
          env: deps.env,
        });
        let existing: number;
        try {
          existing = (await probe.snapshots()).length;
        } catch (error) {
          return { ok: false, reason: `${(error as Error).message}. Nothing changed.` };
        }
        const stored = installStorageSecrets(home, deps.env, storageRestic);
        for (const name of [RESTIC_SECRETS.password, RESTIC_SECRETS.accessKeyId, RESTIC_SECRETS.secretAccessKey]) {
          const value = typed(name);
          if (value !== undefined) await stored.set(name, value);
          else await stored.delete(name);
        }
        const audit = { surface: by.via, osUser: osUserName() };
        await registry.setInstallSetting('storage_restic_repository', trimmed, audit);
        await registry.setInstallSetting('storage_adapter', STORAGE_RESTIC_ID, audit);
        return {
          ok: true,
          adapter: STORAGE_RESTIC_ID,
          lines: [
            `Backups go to the ${check.kind} repository, encrypted with the password you typed.`,
            existing > 0
              ? `The repository already holds ${existing} snapshot(s) of this install.`
              : 'The repository is created with the first backup.',
            'A backup runs every night at 03:00 while cardea start runs; run cardea storage backup to take one now.',
          ],
        };
      } finally {
        await registry.close();
      }
    },
  };
}
