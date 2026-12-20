// `cardea operator-address …`: thin wrappers over the operator address operations (s12-operator-address); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { operatorAddressGetOperation, operatorAddressSetOperation } from '../../operations/ops/operator-address.js';

export function registerCommands(program: Command): void {
  const address = program
    .command('operator-address')
    .description('The trusted https address your phone reaches the operator UI on; never public.');
  registerOperationCommand(address, operatorAddressGetOperation, { name: 'show' });
  registerOperationCommand(address, operatorAddressSetOperation, {
    name: 'set',
    options: [
      { flags: '--provider <provider>', field: 'provider', description: 'none, tailscale or own_url' },
      {
        flags: '--url <url>',
        field: 'url',
        description: 'with own_url: your https address, like https://cardea.home.example',
      },
    ],
  });
}
