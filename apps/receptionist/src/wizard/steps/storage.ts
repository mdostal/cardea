// The wizard step "Where your data is kept" (D59, S8.30).
// Defaults to `storage.local` (this machine); choosing `storage.folder` asks for the folder path.
import { isAbsolute } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { DEFAULT_STORAGE_ADAPTER } from '../../settings/install.js';
import type { CoreWizardStep } from '../plan.js';

export const STORAGE_STEP_ID = 'storage_destination';
export const STORAGE_FOLDER_STEP_ID = 'storage.folder';
export const STORAGE_ADAPTER_KEY = 'storage.adapter';
export const STORAGE_FOLDER_KEY = 'storage.folder';

export const STORAGE_ADAPTER_CHOICES = ['storage.local', 'storage.folder'] as const;

export const STORAGE_STEP: CoreWizardStep = {
  id: STORAGE_STEP_ID,
  title: 'Where your data is kept',
  help: [
    'Live SQLite databases always stay on this machine.',
    'Choose where backups, exports and recordings are kept:',
    '- storage.local: this machine (the Cardea home folder, default).',
    '- storage.folder: another folder or mounted disk.',
  ].join('\n'),
  fields: [
    {
      name: STORAGE_ADAPTER_KEY,
      label: 'Where your data is kept',
      kind: 'choice',
      required: true,
      choices: [...STORAGE_ADAPTER_CHOICES],
      default: DEFAULT_STORAGE_ADAPTER,
    },
  ],
};

export const STORAGE_FOLDER_STEP: CoreWizardStep = {
  id: STORAGE_FOLDER_STEP_ID,
  title: 'Folder for backups and recordings',
  help: 'Enter an absolute path to a folder or mounted disk. Live SQLite databases stay on this machine.',
  fields: [
    {
      name: STORAGE_FOLDER_KEY,
      label: 'Folder path',
      kind: 'text',
      required: true,
    },
  ],
  check(answers) {
    const raw = answers[STORAGE_FOLDER_KEY];
    if (typeof raw !== 'string' || !isAbsolute(raw.trim())) {
      return `${STORAGE_FOLDER_KEY} must be an absolute folder path.`;
    }
    if (raw.includes('\0')) {
      return `${STORAGE_FOLDER_KEY} must not contain NUL bytes.`;
    }
    return undefined;
  },
};

export function needsStorageFolder(answers: Answers): boolean {
  return answers[STORAGE_ADAPTER_KEY] === 'storage.folder';
}

export interface StorageWizardChoice {
  adapter: string;
  folder?: string;
}

export function storageFromAnswers(answers: Answers): StorageWizardChoice {
  const raw = answers[STORAGE_ADAPTER_KEY];
  const adapter = typeof raw === 'string' && raw.length > 0 ? raw : DEFAULT_STORAGE_ADAPTER;
  if (adapter === 'storage.folder') {
    const folder = typeof answers[STORAGE_FOLDER_KEY] === 'string' ? answers[STORAGE_FOLDER_KEY].trim() : undefined;
    return folder ? { adapter, folder } : { adapter };
  }
  return { adapter };
}
