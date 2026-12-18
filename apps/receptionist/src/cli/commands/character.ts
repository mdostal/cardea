// `cardea character ...`: thin wrappers over the character operations (s9-character-format, D27).

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  characterImportOperation,
  characterRefreshOperation,
  characterRemoveOperation,
  characterShowOperation,
  characterValidateOperation,
} from '../../operations/ops/character.js';
import { characterGalleryOperation, characterPlaceOperation } from '../../operations/ops/character-images.js';
import { characterSampleOperation, characterVoicesOperation } from '../../operations/ops/character-voice.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const folderArg = { name: 'folder', field: 'folder', description: 'path to the character folder' } as const;

export function registerCommands(program: Command): void {
  const group = characterShowOperation.name.split('.')[0] ?? 'characters';
  const character = program.command(group).description('Validate, show, import and remove receptionist characters.');
  const image = {
    flags: '--image <id>',
    field: 'image',
    description: 'image ID or background colour from character gallery',
  };
  registerOperationCommand(character, characterGalleryOperation, {
    name: 'gallery',
    arguments: [slug],
    options: [image],
  });
  registerOperationCommand(character, characterPlaceOperation, {
    name: 'place',
    arguments: [slug, { name: 'state', field: 'state', description: 'conversation state or background' }],
    options: [image],
  });
  registerOperationCommand(character, characterShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(character, characterRefreshOperation, { name: 'refresh', arguments: [slug] });
  registerOperationCommand(character, characterValidateOperation, { name: 'validate', arguments: [folderArg] });
  registerOperationCommand(character, characterImportOperation, {
    name: 'import',
    arguments: [slug],
    options: [
      { flags: '--folder <path>', field: 'folder', description: 'path to a local character folder' },
      { flags: '--default', field: 'default', description: 'import the bundled default Doorway Voice character' },
      { flags: '--adapter <id>', field: 'adapter', description: 'character adapter id (default: character.local)' },
    ],
  });
  registerOperationCommand(character, characterRemoveOperation, { name: 'remove', arguments: [slug] });
  const provider = {
    flags: '--provider <name>',
    field: 'provider',
    description: "speech provider: google or openai (default: the character's, else google)",
  };
  registerOperationCommand(character, characterVoicesOperation, {
    name: 'voices',
    arguments: [slug],
    options: [provider],
  });
  registerOperationCommand(character, characterSampleOperation, {
    name: 'sample',
    arguments: [slug, { name: 'voice', field: 'voice', description: 'the voice to hear, e.g. Puck' }],
    options: [
      provider,
      {
        flags: '--model <name>',
        field: 'model',
        description: "speech model (default: the character's or the provider's)",
      },
      {
        flags: '--text <line>',
        field: 'text',
        description: "what to say, at most 300 characters (default: the receptionist's opening line)",
      },
    ],
  });
}
