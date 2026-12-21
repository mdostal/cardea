// `cardea where …`: thin wrappers over the where operations (s11-where-it-runs); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { HOST_CAPABILITY, hostInspect, hostQuote, hostRelease, hostRent } from '../../operations/ops/host.js';
import {
  whereModelCheckOperation,
  whereMoveOperation,
  whereReceiveOperation,
  whereServiceInstallOperation,
  whereServiceRemoveOperation,
  whereShowOperation,
} from '../../operations/ops/where.js';

const SLUG = { name: 'slug', field: 'slug', description: 'the receptionist' };

export function registerCommands(program: Command): void {
  const host = program.command(HOST_CAPABILITY).description('Rent, inspect or release a server.');
  const region = { flags: '--region <region>', field: 'region', description: 'US-EAST-VA (default) or US-WEST-OR' };
  const serviceName = { name: 'service', field: 'service', description: 'OVH US VPS service name' };
  registerOperationCommand(host, hostQuote, { name: 'quote', options: [region] });
  registerOperationCommand(host, hostRent, {
    name: 'rent',
    arguments: [SLUG],
    options: [
      region,
      {
        flags: '--monthly-usd <amount>',
        field: 'monthlyUsd',
        description: 'Monthly price from host quote, including cents',
      },
    ],
  });
  registerOperationCommand(host, hostInspect, { name: 'inspect', arguments: [serviceName] });
  registerOperationCommand(host, hostRelease, { name: 'release', arguments: [serviceName] });
  const where = program
    .command('where')
    .description("Where Cardea runs: this machine (with a user service at boot) or the operator's own server.");
  registerOperationCommand(where, whereShowOperation, { name: 'show' });
  const service = where.command('service').description('The user service that starts Cardea at boot on this machine.');
  registerOperationCommand(service, whereServiceInstallOperation, {
    name: 'install',
    options: [{ flags: '--kind <kind>', field: 'kind', description: 'systemd (Node) or podman (default systemd)' }],
  });
  registerOperationCommand(service, whereServiceRemoveOperation, { name: 'remove' });
  registerOperationCommand(where, whereMoveOperation, {
    name: 'move',
    arguments: [SLUG],
    options: [
      {
        flags: '--host <host>',
        field: 'host',
        description: 'an SSH host you already use: a name from your SSH config or user@host',
      },
    ],
  });
  registerOperationCommand(where, whereReceiveOperation, {
    name: 'receive',
    options: [{ flags: '--from <dir>', field: 'from', description: 'the copy where.move left on this server' }],
  });
  const model = where.command('model').description('The model a receptionist uses, where it runs.');
  registerOperationCommand(model, whereModelCheckOperation, { name: 'check', arguments: [SLUG] });
}
