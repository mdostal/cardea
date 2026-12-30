// `cardea room_sound ...`: thin wrappers over the room sound operations (D79, D27).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  roomSoundAddOperation,
  roomSoundPreviewOperation,
  roomSoundRemoveOperation,
  roomSoundSetOperation,
  roomSoundShowOperation,
} from '../../operations/ops/room-sound.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  // The command group is the first part of the operation names.
  const group = roomSoundShowOperation.name.slice(0, roomSoundShowOperation.name.indexOf('.'));
  const roomSound = program
    .command(group)
    .description("Show, set and add to the quiet room sound under a receptionist's voice.");
  registerOperationCommand(roomSound, roomSoundShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(roomSound, roomSoundSetOperation, {
    name: 'set',
    arguments: [slug],
    options: [
      { flags: '--choice <choice>', field: 'choice', description: 'none, a kind, or random' },
      { flags: '--kinds <kinds>', field: 'kinds', description: 'the kinds random picks from, comma-separated' },
      { flags: '--level <dbfs>', field: 'level', description: 'the level in dBFS, -60 to -36' },
      { flags: '--own <name>', field: 'own', description: 'which of your own sounds own plays, or any' },
    ],
  });
  registerOperationCommand(roomSound, roomSoundAddOperation, {
    name: 'add',
    arguments: [{ name: 'file', field: 'file', description: 'a 16-bit PCM WAV file on this machine' }],
    options: [
      { flags: '--kind <kind>', field: 'kind', description: 'play it instead of the shipped one of this kind' },
    ],
  });
  registerOperationCommand(roomSound, roomSoundPreviewOperation, {
    name: 'preview',
    arguments: [slug, { name: 'sound', field: 'sound', description: 'fan, home, office, coffee_shop or own' }],
    options: [
      { flags: '--name <name>', field: 'name', description: 'which of your own sounds' },
      { flags: '--level <dbfs>', field: 'level', description: 'the level to hear, -60 to -36' },
      { flags: '--alone', field: 'alone', description: 'the sound without the voice' },
      { flags: '--make-voice', field: 'make_voice', description: 'use your voice service when no sample is here' },
    ],
  });
  registerOperationCommand(roomSound, roomSoundRemoveOperation, {
    name: 'remove',
    arguments: [{ name: 'name', field: 'name', description: 'the name of one of your own sounds' }],
    options: [{ flags: '--kind <kind>', field: 'kind', description: 'the kind it was added for; own by default' }],
  });
}
