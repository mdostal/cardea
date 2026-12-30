// The functions behind the `storage` operations (PANT-2887): list the backups the install storage
// adapter holds, run a copy now, and connect `storage.restic`. Connecting is approval-required (D41):
// the repository password and bucket keys are typed by a person at the terminal, checked against the
// repository with restic, and only then stored with the repository and the adapter choice.
import { Secret } from '@cardea/conversation';
import {
  checkResticRepository,
  createResticStorage,
  findProgram,
  findResticBinary,
  RCLONE_FIX,
  RCLONE_MISSING,
  RESTIC_SECRETS,
  type ResticRepositoryKind,
  type ResticRunner,
  readServiceAccountKey,
  STORAGE_RESTIC_ID,
  spawnResticRunner,
  storageRestic,
} from '../adapters/storage/restic.js';
import type { HomePath } from '../home/resolve.js';
import { copyInstallToStorage, type StorageCopyResult } from '../lifecycle/storage-copy.js';
import type { ChangeBy, StorageBackupsResult, StorageServices, TerminalSecretField } from '../operations/types.js';
import { openInstalledRegistry, saveInstallStorage } from '../settings/install.js';
import { osUserName } from '../settings/service.js';
import { installStorageDir, installStorageSecrets, openInstallStorage } from './install-storage.js';

type Env = Readonly<Record<string, string | undefined>>;

const LABELS: Readonly<Record<string, string>> = {
  [RESTIC_SECRETS.password]: 'Repository password (keep a copy somewhere safe: without it no backup can be restored)',
  [RESTIC_SECRETS.accessKeyId]: 'Bucket key id (Backblaze B2: keyID)',
  [RESTIC_SECRETS.secretAccessKey]: 'Bucket secret key (Backblaze B2: applicationKey)',
  [RESTIC_SECRETS.serviceAccountKey]:
    'Service account key: the full path of the JSON file Google gave you, or its content',
};

/** The values typed at the terminal for `repository`: the password, plus the keys of its bucket. */
export function resticSecretFields(repository: string): readonly TerminalSecretField[] {
  const check = checkResticRepository(repository.trim());
  const kind = check.ok ? check.kind : undefined;
  const names = [
    RESTIC_SECRETS.password,
    ...(kind === 's3' ? [RESTIC_SECRETS.accessKeyId, RESTIC_SECRETS.secretAccessKey] : []),
    ...(kind === 'gs' ? [RESTIC_SECRETS.serviceAccountKey] : []),
  ];
  return names.map((name) => ({ name, label: LABELS[name] ?? '', required: true }));
}

const PLACES: Readonly<Record<ResticRepositoryKind, string>> = {
  gs: 'the Google Cloud Storage bucket',
  s3: 'the bucket',
  sftp: 'the SFTP server',
  rclone: 'the place rclone knows by that name',
  local: 'the folder',
};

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
      if (check.kind === 'rclone' && deps.runner === undefined && !findProgram('rclone', deps.env.PATH)) {
        return { ok: false, reason: `${RCLONE_MISSING} ${RCLONE_FIX} Nothing changed.` };
      }
      const account = typed(RESTIC_SECRETS.serviceAccountKey);
      const google = check.kind === 'gs' && account ? readServiceAccountKey(account.reveal()) : undefined;
      if (google?.ok === false) return { ok: false, reason: `${google.reason} Nothing changed.` };
      const registry = await openInstalledRegistry(home);
      const instanceId = registry.instanceId;
      await registry.close();
      {
        const password = typed(RESTIC_SECRETS.password);
        const accessKeyId = typed(RESTIC_SECRETS.accessKeyId);
        const secretAccessKey = typed(RESTIC_SECRETS.secretAccessKey);
        if (password === undefined) return { ok: false, reason: 'PASSWORD must be typed; nothing changed.' };
        // Reach the repository with the typed values before anything is stored. A new repository is
        // created on the first backup; an existing one must open with this password.
        const probe = createResticStorage({
          dir: installStorageDir(home, STORAGE_RESTIC_ID),
          instanceId,
          repository: trimmed,
          credentials: {
            password: password.reveal(),
            ...(accessKeyId === undefined ? {} : { accessKeyId: accessKeyId.reveal() }),
            ...(secretAccessKey === undefined ? {} : { secretAccessKey: secretAccessKey.reveal() }),
            ...(google === undefined ? {} : { serviceAccountKey: google.key }),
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
        for (const name of Object.values(RESTIC_SECRETS)) {
          const value = name === RESTIC_SECRETS.serviceAccountKey ? google && Secret.of(google.key) : typed(name);
          if (value !== undefined) await stored.set(name, value);
          else await stored.delete(name);
        }
        await saveInstallStorage(
          home,
          { adapter: STORAGE_RESTIC_ID, repository: trimmed },
          { surface: by.via, osUser: osUserName() },
        );
        return {
          ok: true,
          adapter: STORAGE_RESTIC_ID,
          lines: [
            `Backups go to ${PLACES[check.kind]}, encrypted with the password you typed.`,
            existing > 0
              ? `The repository already holds ${existing} snapshot(s) of this install.`
              : 'The repository is created with the first backup.',
            'A backup runs every night at 03:00 while cardea start runs; run cardea storage backup to take one now.',
          ],
        };
      }
    },
  };
}
