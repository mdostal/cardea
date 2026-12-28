// `cardea assistants …` and `cardea roles …` (PANT-3333, D108): thin wrappers over the assistants and roles
// operations; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  assistantsGreetingsSetOperation,
  assistantsGreetingsShowOperation,
  assistantsGreetingsSuggestOperation,
} from '../../operations/ops/assistant-greetings.js';
import {
  assistantsCompareOperation,
  assistantsFaceOperation,
  assistantsListOperation,
  assistantsRemoveOperation,
  assistantsSetOperation,
  rolesAssignOperation,
  rolesShowOperation,
  rolesTemplatesOperation,
} from '../../operations/ops/assistants.js';
import { assistantsStartersOperation } from '../../operations/ops/customize.js';
import { OperationError } from '../../operations/registry.js';

const repeat = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

/** `--weight ada=60`, repeatable, into `{ ada: 60 }`; the operation checks the range. */
const weight = (value: string, previous: unknown): Record<string, number> => {
  const match = /^([^=\s]+)=(\d+)$/.exec(value.trim());
  if (match === null) throw new OperationError(`--weight takes assistant=number, e.g. ada=60; got "${value}".`);
  const known = typeof previous === 'object' && previous !== null ? (previous as Record<string, number>) : {};
  return { ...known, [match[1] as string]: Number(match[2]) };
};

/** `--line "hello=Hi, {name} here."`, repeatable; `extra:off=…` keeps a line and never says it. The operation checks both. */
const greeting = (value: string, previous: unknown): unknown[] => {
  const match = /^\s*(\w+)(?:@(\w+))?(:off)?\s*=([\s\S]*)$/.exec(value);
  if (match === null)
    throw new OperationError(`--line takes kind=text, e.g. "hello=Hi, {name} here."; got "${value}".`);
  // Where it is said (PANT-3754): kind@meeting or kind@both; without one, the phone.
  const line = { kind: match[1], text: match[4], on: match[3] === undefined, use: match[2] ?? 'phone' };
  return [...(Array.isArray(previous) ? previous : []), line];
};

const yesNo = (value: string): boolean => {
  if (value === 'yes') return true;
  if (value === 'no') return false;
  throw new OperationError(`--keep takes yes or no; got "${value}".`);
};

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
        flags: '--character <id>',
        field: 'character',
        description: 'the library character (look, voice, manner) it wears; cardea character list shows them',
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
  registerOperationCommand(assistants, assistantsStartersOperation, { name: 'starters' });
  registerOperationCommand(assistants, assistantsRemoveOperation, {
    name: 'remove',
    arguments: [{ name: 'assistant', field: 'assistant', description: 'the assistant slug' }],
  });
  registerOperationCommand(assistants, assistantsFaceOperation, {
    name: 'face',
    arguments: [
      { name: 'assistant', field: 'assistant', description: 'the assistant slug' },
      { name: 'face', field: 'face', description: 'picture, 2d or 3d' },
    ],
  });
  registerOperationCommand(assistants, assistantsCompareOperation, {
    name: 'compare',
    arguments: [
      { name: 'role', field: 'role', description: 'one role (receptionist slug); all without it', optional: true },
    ],
    options: [
      { flags: '--since <time>', field: 'since', description: 'only calls from this ISO time on' },
      {
        flags: '--from-mix-only',
        field: 'from_mix_only',
        description: "only calls the role's mix picked for, so each assistant meets callers drawn the same way",
      },
    ],
  });

  const greetings = assistants
    .command('greetings')
    .description('What an assistant may open with: lines it varies between, each with a switch.');
  const assistant = [{ name: 'assistant', field: 'assistant', description: 'the assistant slug' }];
  registerOperationCommand(greetings, assistantsGreetingsShowOperation, { name: 'show', arguments: assistant });
  registerOperationCommand(greetings, assistantsGreetingsSetOperation, {
    name: 'set',
    arguments: assistant,
    options: [
      {
        flags: '--line <kind=text>',
        field: 'lines',
        description:
          'a line of kind hello, extra, asks_who or offers_help, said on the phone; kind@meeting=text or kind@both=text says it in meetings or in both, kind:off=text keeps it and never says it (repeat; together they are the whole list)',
        parse: greeting,
      },
      {
        flags: '--kind-off <kind>',
        field: 'off',
        description: 'a kind whose lines are never said (repeat for more)',
        parse: repeat,
      },
    ],
  });
  registerOperationCommand(greetings, assistantsGreetingsSuggestOperation, { name: 'suggest', arguments: assistant });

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
      { flags: '--pick <pick>', field: 'pick', description: 'one (the default answers) or mix (picked by weight)' },
      {
        flags: '--weight <assistant=number>',
        field: 'weights',
        description: "with --pick mix, an assistant's weight from 1 to 100 (repeat; absent weighs all the same)",
        parse: weight,
      },
      {
        flags: '--keep <yes|no>',
        field: 'keep_per_contact',
        description: 'with --pick mix, whether a person meets the same assistant again (default yes)',
        parse: yesNo,
      },
      {
        flags: '--turn <call|week>',
        field: 'turn',
        description: 'with --pick mix, pick for each call (default) or give each assistant its week in turn',
      },
    ],
  });
}
