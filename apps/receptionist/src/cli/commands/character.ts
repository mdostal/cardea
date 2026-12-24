// `cardea character ...`: thin wrappers over the character operations (s9-character-format, s20-character-library,
// D27). A character is named by its library id, or, for one release, by a receptionist's slug for the character
// that receptionist's own assistant wears (PANT-3378); the positional takes either, `--slug` only the latter.

import type { Command } from 'commander';
import { isCharacterId } from '../../character/library.js';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  characterImportOperation,
  characterListOperation,
  characterRefreshOperation,
  characterRemoveOperation,
  characterShowOperation,
  characterValidateOperation,
} from '../../operations/ops/character.js';
import { characterGalleryOperation, characterPlaceOperation } from '../../operations/ops/character-images.js';
import { characterSampleOperation, characterVoicesOperation } from '../../operations/ops/character-voice.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const characterArg = {
  name: 'character',
  field: 'id',
  description: "a character id from character list, or a receptionist's slug for the character its assistant wears",
  fieldFor: (value: string) => (isCharacterId(value) ? 'id' : 'slug'),
} as const;
const slugOption = {
  flags: '--slug <receptionist>',
  field: 'slug',
  description: "the character this receptionist's own assistant wears",
} as const;
const folderArg = { name: 'folder', field: 'folder', description: 'path to the character folder' } as const;

export function registerCommands(program: Command): void {
  const group = characterShowOperation.name.split('.')[0] ?? 'characters';
  const character = program
    .command(group)
    .description("List, validate, show, import and remove the characters in this install's library.");
  const image = {
    flags: '--image <id>',
    field: 'image',
    description: 'image ID or background colour from character gallery',
  };
  registerOperationCommand(character, characterListOperation, { name: 'list' });
  registerOperationCommand(character, characterGalleryOperation, {
    name: 'gallery',
    arguments: [{ ...characterArg, optional: true }],
    options: [slugOption, image],
  });
  registerOperationCommand(character, characterPlaceOperation, {
    name: 'place',
    arguments: [characterArg, { name: 'state', field: 'state', description: 'conversation state or background' }],
    options: [image],
  });
  registerOperationCommand(character, characterShowOperation, {
    name: 'show',
    arguments: [{ ...characterArg, optional: true }],
    options: [slugOption],
  });
  registerOperationCommand(character, characterRefreshOperation, { name: 'refresh', arguments: [slug] });
  registerOperationCommand(character, characterValidateOperation, { name: 'validate', arguments: [folderArg] });
  registerOperationCommand(character, characterImportOperation, {
    name: 'import',
    arguments: [
      { ...slug, optional: true, description: 'the receptionist whose own assistant wears it (absent: library only)' },
    ],
    options: [
      { flags: '--folder <path>', field: 'folder', description: 'path to a local character folder' },
      { flags: '--default', field: 'default', description: 'import the bundled default Doorway Voice character' },
      { flags: '--adapter <id>', field: 'adapter', description: 'character adapter id (default: character.local)' },
    ],
  });
  registerOperationCommand(character, characterRemoveOperation, {
    name: 'remove',
    arguments: [{ ...characterArg, optional: true }],
    options: [slugOption],
  });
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
