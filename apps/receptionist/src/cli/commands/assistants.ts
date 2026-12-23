// `cardea assistants …` and `cardea roles …` (PANT-3333, D108): thin wrappers over the assistants and roles
// operations; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  assistantsListOperation,
  assistantsRemoveOperation,
  assistantsSetOperation,
  rolesAssignOperation,
  rolesShowOperation,
  rolesTemplatesOperation,
} from '../../operations/ops/assistants.js';

const repeat = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

export function registerCommands(program: Command): void {
  const assistants = program
    .command('assistants')
    .description(
      "This install's assistants: who answers (name and manner). What may be known, said and done is the role's.",
    );
  registerOperationCommand(assistants, assistantsListOperation, { name: 'list' });
  registerOperationCommand(assistants, assistantsSetOperation, {
    name: 'set',
    arguments: [{ name: 'assistant', field: 'assistant', description: 'the assistant slug' }],
    options: [
      { flags: '--name <name>', field: 'name', description: 'the name callers hear' },
      { flags: '--tone <text>', field: 'tone', description: 'how it sounds, e.g. "warm and brief"' },
      { flags: '--bio <text>', field: 'bio', description: 'a short description of who it is' },
      {
        flags: '--character-of <receptionist>',
        field: 'character_of',
        description: 'the receptionist whose installed character (look, voice, manner) it wears',
      },
      { flags: '--voice <voice>', field: 'voice', description: 'its own voice, on every role it holds' },
      {
        flags: '--voice-provider <provider>',
        field: 'voice_provider',
        description: 'the speech provider of that voice',
      },
      { flags: '--voice-model <model>', field: 'voice_model', description: 'the speech model of that voice' },
      { flags: '--voice-instructions <text>', field: 'voice_instructions', description: 'how that voice speaks' },
      { flags: '--meeting-name <name>', field: 'meeting_name', description: 'the name a meeting shows, as written' },
    ],
  });
  registerOperationCommand(assistants, assistantsRemoveOperation, {
    name: 'remove',
    arguments: [{ name: 'assistant', field: 'assistant', description: 'the assistant slug' }],
  });

  const roles = program
    .command('roles')
    .description('Roles (receptionists): who each one serves and which assistants may answer for it.');
  registerOperationCommand(roles, rolesTemplatesOperation, { name: 'templates' });
  registerOperationCommand(roles, rolesShowOperation, { name: 'show' });
  registerOperationCommand(roles, rolesAssignOperation, {
    name: 'assign',
    arguments: [{ name: 'role', field: 'role', description: 'the receptionist slug' }],
    options: [
      { flags: '--audience <audience>', field: 'audience', description: 'outside or inside' },
      { flags: '--default <assistant>', field: 'default_assistant', description: 'the assistant used by default' },
      {
        flags: '--allow <assistant>',
        field: 'allowed',
        description: 'another assistant this role allows (repeat for more)',
        parse: repeat,
      },
    ],
  });
}
