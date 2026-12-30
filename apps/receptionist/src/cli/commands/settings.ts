// `cardea settings show|set|adapter|wizard`, `cardea settings rules show|set` and `cardea settings
// install show|set`: thin wrappers over the settings operations (B2.18); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { settingsForwardListOperation, settingsForwardSetOperation } from '../../operations/ops/forward.js';
import { settingsRulesSetOperation, settingsRulesShowOperation } from '../../operations/ops/rules.js';
import {
  settingsAdapterOperation,
  settingsInstallSetOperation,
  settingsInstallShowOperation,
  settingsRecordingOperation,
  settingsSetOperation,
  settingsShowOperation,
  settingsThinkingOperation,
  settingsWizardOperation,
} from '../../operations/ops/settings.js';
import { rulesLearnOperation } from '../../operations/ops/your-rules.js';

export function registerCommands(program: Command): void {
  const settings = program.command('settings').description('Show and change the settings of a receptionist.');
  const slug = { name: 'slug', field: 'slug', description: 'the receptionist' };
  registerOperationCommand(settings, settingsShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(settings, settingsThinkingOperation, { name: 'thinking', arguments: [slug] });
  registerOperationCommand(settings, settingsRecordingOperation, {
    name: 'recording',
    arguments: [slug],
    options: [
      {
        flags: '--wording <text>',
        field: 'wording',
        description: 'short, long or your own sentence; the stored one when left out',
      },
    ],
  });
  registerOperationCommand(settings, settingsSetOperation, {
    name: 'set',
    arguments: [
      slug,
      { name: 'key', field: 'key', description: 'the setting, for example level or response_rules.may_respond' },
      { name: 'value', field: 'value', description: 'the new value' },
    ],
  });
  registerOperationCommand(settings, settingsAdapterOperation, {
    name: 'adapter',
    arguments: [
      slug,
      { name: 'capability', field: 'capability', description: 'the capability, for example memory' },
      { name: 'adapter', field: 'adapter', description: 'the adapter id, or none' },
    ],
  });
  registerOperationCommand(settings, settingsWizardOperation, {
    name: 'wizard',
    arguments: [
      slug,
      {
        name: 'capability',
        field: 'capability',
        description:
          'the capability to reconfigure (for example memory), answers for what it answers callers, or phone to finish phone setup; asked when left out',
        optional: true,
      },
    ],
    options: [{ flags: '--adapter <id>', field: 'adapter', description: 'the adapter to use, or none' }],
    exitCode: (output) => ((output as { phone?: string }).phone === 'pending' ? 1 : 0),
  });

  const forward = settings.command('forward').description('Show and change the phones callers are put through to.');
  registerOperationCommand(forward, settingsForwardListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(forward, settingsForwardSetOperation, {
    name: 'set',
    arguments: [slug],
    options: [
      {
        flags: '--targets <list>',
        field: 'targets',
        description:
          'the whole list, in order, separated by semicolons: label=number, label=mine for your own phone, the id of one to keep, or none',
      },
      { flags: '--abroad', field: 'abroad', description: 'a new number may be in another country' },
    ],
  });

  const rules = settings
    .command('rules')
    .description('Show and change what a receptionist may answer callers, and what it must never say.');
  registerOperationCommand(rules, settingsRulesShowOperation, { name: 'show', arguments: [slug] });
  // PANT-3530: suggest rules from a file and recent calls, each with its sentence; nothing applies without a yes.
  registerOperationCommand(rules, rulesLearnOperation, {
    name: 'learn',
    arguments: [slug],
    options: [
      { flags: '--file <path>', field: 'text', read: 'text', description: 'notes or a transcript, as a UTF-8 file' },
      {
        flags: '--calls <n>',
        field: 'calls',
        description: 'also read this many recent calls: their Circleback notes and your own lines',
        parse: (value) => Number(value),
      },
    ],
  });
  registerOperationCommand(rules, settingsRulesSetOperation, {
    name: 'set',
    arguments: [slug, { name: 'block', field: 'block', description: 'the rule block: answers or accounts' }],
    options: [
      {
        flags: '--sources <kinds>',
        field: 'sources',
        description: 'the public entries to answer from: faq, offer, info (comma-separated), or none',
      },
      {
        flags: '--max-entries-per-turn <n>',
        field: 'max_entries_per_turn',
        description: 'at most this many entries for one question (1-5)',
      },
      {
        flags: '--when-unknown <what>',
        field: 'when_unknown',
        description: 'take_message to offer a message, or say_unknown',
      },
      {
        flags: '--never-say <phrases>',
        field: 'never_say',
        description: 'the whole never-say list, separated by semicolons, or none',
      },
      {
        flags: '--never-say-add <phrase>',
        field: 'never_say_add',
        description: 'add one phrase to the never-say list',
      },
      { flags: '--never-say-remove <phrase>', field: 'never_say_remove', description: 'take one phrase off the list' },
      {
        flags: '--min-assurance <level>',
        field: 'min_assurance',
        description: 'accounts: minimum caller assurance (carrier_attested or verified)',
      },
      {
        flags: '--fields <names>',
        field: 'keys',
        description: 'accounts: allowed account keys (comma-separated, up to 20), or none',
      },
      { flags: '--add-field <name>', field: 'key_add', description: 'accounts: add one allowed account key' },
      { flags: '--remove-field <name>', field: 'key_remove', description: 'accounts: remove one allowed account key' },
    ],
  });

  const install = settings.command('install').description('Show and change the install-level settings.');
  registerOperationCommand(install, settingsInstallShowOperation, { name: 'show' });
  registerOperationCommand(install, settingsInstallSetOperation, {
    name: 'set',
    arguments: [
      { name: 'key', field: 'key', description: 'the setting: public_base_url' },
      { name: 'value', field: 'value', description: 'the new value' },
    ],
  });
}
