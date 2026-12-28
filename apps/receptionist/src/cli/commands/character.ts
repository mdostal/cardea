// `cardea character ...`: thin wrappers over the character operations (s9-character-format, s20-character-library,
// D27). A character is named by its library id, or, for one release, by a receptionist's slug for the character
// that receptionist's own assistant wears (PANT-3378); the positional takes either, `--slug` only the latter.

import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { openInBrowser, runFlayrLink } from '../../operations/interactive/flayr-link.js';
import {
  characterFlayrChangesOperation,
  characterImportOperation,
  characterListOperation,
  characterRefreshOperation,
  characterRemoveOperation,
  characterShowOperation,
  characterValidateOperation,
} from '../../operations/ops/character.js';
import {
  characterFlayrListOperation,
  characterFlayrStatusOperation,
  characterFlayrStillOperation,
  characterFlayrUnlinkOperation,
} from '../../operations/ops/character-flayr.js';
import { characterGalleryOperation, characterPlaceOperation } from '../../operations/ops/character-images.js';
import { characterRefField } from '../../operations/ops/character-ref.js';
import { characterStartersOperation } from '../../operations/ops/character-starters.js';
import { characterSampleOperation, characterVoicesOperation } from '../../operations/ops/character-voice.js';
import { voicesProvidersOperation } from '../../operations/ops/customize.js';
import { formatError } from '../output.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const characterArg = {
  name: 'id',
  field: 'id',
  description: "a character id from character list, or a receptionist's slug for the character its assistant wears",
  fieldFor: characterRefField,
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
  registerOperationCommand(character, characterStartersOperation, {
    name: 'starters',
    options: [
      { flags: '--folder <path>', field: 'folder', description: 'also list the characters in a folder of your own' },
    ],
  });
  registerOperationCommand(character, characterGalleryOperation, {
    name: 'gallery',
    arguments: [{ ...characterArg, optional: true }],
    options: [
      slugOption,
      {
        flags: '--answering',
        field: 'answering',
        description: 'with --slug: the character of the assistant that answers for it',
      },
      image,
    ],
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
  registerOperationCommand(character, characterRefreshOperation, {
    name: 'refresh',
    arguments: [{ ...characterArg, optional: true }],
    options: [slugOption],
  });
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
      { flags: '--flayr <id>', field: 'flayr', description: "a character of this install's linked Flayr account" },
      {
        flags: '--catalogue <id>',
        field: 'catalogue',
        description: 'an entry of the starter catalogue (character starters)',
      },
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
    description: "speech provider, as `character voice-providers` lists it (default: the character's, else google)",
  };
  registerOperationCommand(character, voicesProvidersOperation, { name: 'voice-providers', arguments: [slug] });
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
        flags: '--style <text>',
        field: 'instructions',
        description: "how the voice speaks, at most 300 characters (default: the character's own style)",
      },
      {
        flags: '--text <line>',
        field: 'text',
        description: "what to say, at most 300 characters (default: the receptionist's opening line)",
      },
    ],
  });
  // s20-flayr-link: the install's one Flayr account. `link` wraps no operation (operations/exclusions.ts).
  const flayr = character.command('flayr').description("Link, check or unlink this install's Flayr account.");
  flayr
    .command('link')
    .description('Link a Flayr account with a device code, at a terminal only. The key is stored, never shown.')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (flags: { home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        const end = await runFlayrLink(flags, {
          env: runtime.env,
          isTerminal: runtime.isTerminal === true,
          write: runtime.stdout,
          // Tests open no window.
          ...(runtime.env.CARDEA_TEST === '1' ? {} : { open: openInBrowser }),
        });
        if (end !== 'linked') runtime.setExitCode(1);
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
  registerOperationCommand(flayr, characterFlayrStatusOperation, { name: 'status' });
  registerOperationCommand(flayr, characterFlayrUnlinkOperation, { name: 'unlink' });
  registerOperationCommand(flayr, characterFlayrListOperation, { name: 'list' });
  registerOperationCommand(flayr, characterFlayrStillOperation, {
    name: 'still',
    arguments: [{ name: 'id', field: 'id', description: 'the Flayr character id, from `character flayr list`' }],
  });
  registerOperationCommand(flayr, characterFlayrChangesOperation, {
    name: 'changes',
    arguments: [{ ...characterArg, optional: true }],
    options: [slugOption],
  });
}
