// `cardea public-address …`: thin wrappers over the public address operations (PANT-2886); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  publicAddressCheckOperation,
  publicAddressFixedOperation,
  publicAddressSetOperation,
  publicAddressShowOperation,
} from '../../operations/ops/public-address.js';

export function registerCommands(program: Command): void {
  const address = program
    .command('public-address')
    .description('The public https address the phone company sends calls to; it never serves the operator page.');
  registerOperationCommand(address, publicAddressShowOperation, { name: 'show' });
  registerOperationCommand(address, publicAddressSetOperation, {
    name: 'set',
    arguments: [{ name: 'address', field: 'address', description: 'a name you own, like calls.example.org' }],
  });
  registerOperationCommand(address, publicAddressFixedOperation, { name: 'fixed' });
  registerOperationCommand(address, publicAddressCheckOperation, { name: 'check' });
}
