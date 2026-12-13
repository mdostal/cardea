// `cardea settings show|set|adapter|wizard` and `cardea settings install show|set`: thin wrappers over the
// settings operations (B2.18); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  settingsAdapterOperation,
  settingsInstallSetOperation,
  settingsInstallShowOperation,
  settingsSetOperation,
  settingsShowOperation,
  settingsWizardOperation,
} from '../../operations/ops/settings.js';

export function registerCommands(program: Command): void {
  const settings = program.command('settings').description('Show and change the settings of a receptionist.');
  const slug = { name: 'slug', field: 'slug', description: 'the receptionist' };
  registerOperationCommand(settings, settingsShowOperation, { name: 'show', arguments: [slug] });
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
          'the capability to reconfigure (for example memory), or phone to finish phone setup; asked when left out',
        optional: true,
      },
    ],
    options: [{ flags: '--adapter <id>', field: 'adapter', description: 'the adapter to use, or none' }],
    exitCode: (output) => ((output as { phone?: string }).phone === 'pending' ? 1 : 0),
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
