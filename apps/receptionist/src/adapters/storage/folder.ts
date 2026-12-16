// `storage.folder`: keeps recordings, exports and backups in another folder or mounted disk.
import { accessSync, existsSync, constants as fsConstants, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { STORAGE_CAPABILITY, type StorageAdapter } from '../../contracts/storage.js';
import { createFsStorageAdapter } from './fs-store.js';

import { claimFolder } from './owner.js';

export const storageFolderSettingsSchema = z
  .object({
    path: z.string().min(1, 'Folder path is required'),
  })
  .strict();

export type StorageFolderSettings = z.infer<typeof storageFolderSettingsSchema>;

export const storageFolder: AdapterDescriptor<typeof STORAGE_CAPABILITY> = {
  descriptorVersion: 1,
  id: 'storage.folder',
  capability: STORAGE_CAPABILITY,
  title: 'Another folder or mounted disk',
  summary: 'Copies backups, exports and recordings to another folder or mounted disk.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: storageFolderSettingsSchema,
  secrets: [],
  wizardSteps: [
    {
      id: 'folder-storage',
      title: 'Storage folder',
      help: 'Enter an absolute path to a folder or mounted disk. Live SQLite databases stay on this machine.',
      fields: [{ name: 'path', label: 'Folder path', kind: 'text', required: true }],
      check(answers) {
        const value = answers.path;
        if (typeof value !== 'string' || !isAbsolute(value.trim())) {
          return 'path must be an absolute folder path.';
        }
        if (value.includes('\0')) return 'path must not contain NUL bytes.';
        return undefined;
      },
    },
  ],
  async doctor(ctx) {
    return [
      {
        level: 'ok',
        message: `storage.folder: configured for ${ctx.scopeId}; live databases stay on this machine.`,
      },
    ];
  },
  async create(scope, rawSettings): Promise<StorageAdapter> {
    const { path } = storageFolderSettingsSchema.parse(rawSettings);
    if (!isAbsolute(path)) {
      throw new Error(`storage.folder path must be absolute: ${path}`);
    }
    return { ...createFsStorageAdapter(path, claimFolder(path, scope.id)), instanceId: scope.id };
  },
};

/** Checks whether a configured `storage.folder` path is usable (exists, is a real directory, writable). */
export function checkStorageFolderPath(folderPath: string): { ok: true } | { ok: false; reason: string } {
  if (!isAbsolute(folderPath)) {
    return { ok: false, reason: `Storage folder ${folderPath} is not an absolute path.` };
  }
  if (!existsSync(folderPath)) {
    return { ok: false, reason: `Storage folder ${folderPath} does not exist.` };
  }
  const stat = lstatSync(folderPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { ok: false, reason: `Storage folder ${folderPath} is not a real directory.` };
  }
  try {
    accessSync(folderPath, fsConstants.W_OK);
  } catch {
    return { ok: false, reason: `Storage folder ${folderPath} is not writable.` };
  }
  return { ok: true };
}
