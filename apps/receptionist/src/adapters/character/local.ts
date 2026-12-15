// The `character.local` adapter (s9-character-format, D65): validates and imports a character from a local folder.
import { resolve } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { validateCharacterFolder } from '../../character/format.js';
import { CHARACTER_CAPABILITY, type CharacterAdapter } from '../../contracts/character.js';

export const CHARACTER_LOCAL_ID = 'character.local' as const;

export function createLocalCharacterAdapter(): CharacterAdapter {
  return {
    async prepareFolder(input) {
      const folder = typeof input.folder === 'string' ? resolve(input.folder) : '';
      const validation = validateCharacterFolder(folder);
      return {
        folder,
        source: folder,
        validation,
      };
    },
  };
}

export const characterLocalDescriptor: AdapterDescriptor<typeof CHARACTER_CAPABILITY> = {
  id: CHARACTER_LOCAL_ID,
  capability: CHARACTER_CAPABILITY,
  displayName: 'Local character folder',
  description: 'Import a character from a local folder containing character.yaml and its images.',
  secrets: [],
  wizardSteps: [
    {
      id: 'character-local-folder',
      title: 'Character folder',
      fields: [
        {
          name: 'folder',
          label: 'Path to the character folder',
          kind: 'text',
          required: true,
        },
      ],
    },
  ],
  create: () => createLocalCharacterAdapter(),
  async doctor() {
    return [{ level: 'ok', message: 'Local character folder adapter is ready.' }];
  },
};
