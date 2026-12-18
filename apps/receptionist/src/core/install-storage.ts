// The install-level storage adapter (D59), built from the stored install settings: `storage.local`,
// `storage.folder` or `storage.restic` (PANT-2887). Its scope is the install: its id is the install
// instance id, its secrets are the `_install` secrets of the adapter, and its own directory is
// `<home>/storage/<adapter-id>` (mode 0700).
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AdapterDescriptor,
  createScope,
  createScopedSecrets,
  INSTALL_SCOPE,
  type SecretBackend,
} from '@cardea/conversation';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import { storageFolder } from '../adapters/storage/folder.js';
import { storageLocal } from '../adapters/storage/local.js';
import { storageRestic } from '../adapters/storage/restic.js';
import type { StorageAdapter } from '../contracts/storage.js';
import type { HomePath } from '../home/resolve.js';
import { installStorageChoice, openInstalledRegistry } from '../settings/install.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The directory that holds one directory per install storage adapter. */
export const INSTALL_STORAGE_DIR = 'storage';

const DESCRIPTORS: Readonly<Record<string, AdapterDescriptor<'storage'>>> = {
  [storageLocal.id]: storageLocal,
  [storageFolder.id]: storageFolder,
  [storageRestic.id]: storageRestic,
};

/** The install storage descriptor by id, or undefined for an id this version does not know. */
export function installStorageDescriptor(id: string): AdapterDescriptor<'storage'> | undefined {
  return Object.hasOwn(DESCRIPTORS, id) ? DESCRIPTORS[id] : undefined;
}

/** `<home>/storage/<adapter-id>`, created 0700; a symlink on the way is refused. */
export function installStorageDir(home: HomePath, adapterId: string): string {
  const parent = join(home, INSTALL_STORAGE_DIR);
  const dir = join(parent, adapterId);
  for (const path of [parent, dir]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${path} must be a real directory.`);
  }
  return dir;
}

/** The `_install` secrets of one storage adapter. */
export function installStorageSecrets(
  home: HomePath,
  env: Env,
  adapter: AdapterDescriptor<'storage'>,
  backend?: SecretBackend,
) {
  return createScopedSecrets({
    scopeId: INSTALL_SCOPE,
    adapterId: adapter.id,
    specs: adapter.secrets,
    backend: backend ?? createLocalSecretBackend({ home, env }),
  });
}

/** Opens the install storage adapter the install settings name. Throws, naming the fix, when it cannot. */
export async function openInstallStorage(
  home: HomePath,
  opts: { env: Env; backend?: SecretBackend },
): Promise<{ adapterId: string; storage: StorageAdapter }> {
  const registry = await openInstalledRegistry(home);
  let instanceId: string;
  let choice: ReturnType<typeof installStorageChoice>;
  try {
    instanceId = registry.instanceId;
    choice = installStorageChoice(await registry.installSettings());
  } finally {
    await registry.close();
  }
  const descriptor = installStorageDescriptor(choice.adapter);
  if (descriptor === undefined) {
    throw new Error(`Storage adapter ${choice.adapter} is not known to this version of Cardea.`);
  }
  let settings: Record<string, string> = {};
  if (descriptor.id === storageFolder.id) {
    if (choice.folder === undefined)
      throw new Error('storage_folder is not set; run cardea settings install set storage_folder <path>.');
    settings = { path: choice.folder };
  } else if (descriptor.id === storageRestic.id) {
    if (choice.repository === undefined) {
      throw new Error('storage_restic_repository is not set; run cardea storage connect <repository>.');
    }
    settings = { repository: choice.repository };
  }
  const scope = createScope({
    id: instanceId,
    displayName: 'install',
    dir: installStorageDir(home, descriptor.id),
    secrets: installStorageSecrets(home, opts.env, descriptor, opts.backend),
  });
  const storage = (await descriptor.create(scope, descriptor.settingsSchema.parse(settings))) as StorageAdapter;
  return { adapterId: descriptor.id, storage };
}
