// `storage.local`: keeps recordings, exports and backups in the Cardea home folder on this machine.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { STORAGE_CAPABILITY, type StorageAdapter } from '../../contracts/storage.js';
import { createFsStorageAdapter } from './fs-store.js';

export const storageLocal: AdapterDescriptor<typeof STORAGE_CAPABILITY> = {
  descriptorVersion: 1,
  id: 'storage.local',
  capability: STORAGE_CAPABILITY,
  title: 'This machine (local home folder)',
  summary: 'Keeps recordings, exports and backups in the Cardea home folder on this machine.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.object({}).strict(),
  secrets: [],
  wizardSteps: [
    {
      id: 'local-storage',
      title: 'Local storage',
      help: 'Files stay in the Cardea home folder on this machine. No extra setup is needed.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'storage.local: files are kept in the local Cardea home folder.' }];
  },
  async create(scope): Promise<StorageAdapter> {
    return createFsStorageAdapter(scope.dir);
  },
};
