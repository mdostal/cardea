// `cardea where …`: thin wrappers over the where operations (s11-where-it-runs); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  HOST_CAPABILITY,
  hostInspect,
  hostQuote,
  hostRelease,
  hostRent,
  rentNeedsAddress,
} from '../../operations/ops/host.js';
import {
  whereAnswerOperation,
  whereModelCheckOperation,
  whereMoveOperation,
  wherePackOperation,
  whereReceiveOperation,
  whereServiceInstallOperation,
  whereServiceRemoveOperation,
  whereShowOperation,
  whereUnpackOperation,
} from '../../operations/ops/where.js';

const SLUG = { name: 'slug', field: 'slug', description: 'the receptionist' };

export function registerCommands(program: Command): void {
  const host = program.command(HOST_CAPABILITY).description('Rent, inspect or release a server.');
  const provider = {
    flags: '--provider <provider>',
    field: 'provider',
    description: 'host.ovh-us (default), host.hetzner, host.ionos, host.vultr or host.digitalocean',
  };
  const region = {
    flags: '--region <region>',
    field: 'region',
    description:
      'US-EAST-VA (default) or US-WEST-OR; a Hetzner location such as ash; an IONOS location such as us/las; a Vultr region such as ewr; a DigitalOcean region such as nyc3',
  };
  const serviceName = {
    name: 'service',
    field: 'service',
    description:
      'OVH US service name, Hetzner server ID, IONOS data center ID, Vultr instance ID or DigitalOcean Droplet ID',
  };
  registerOperationCommand(host, hostQuote, { name: 'quote', options: [provider, region] });
  registerOperationCommand(host, hostRent, {
    name: 'rent',
    arguments: [SLUG],
    options: [
      provider,
      region,
      {
        flags: '--plan <plan>',
        field: 'plan',
        description:
          'Plan from host quote (Hetzner server type, IONOS Cube template, Vultr plan ID or DigitalOcean size slug)',
      },
      { flags: '--ssh-id <id>', field: 'sshKey', description: 'Hetzner project SSH key ID' },
      {
        flags: '--public-key-file <file>',
        field: 'publicKey',
        read: 'text',
        description:
          'IONOS, Vultr, DigitalOcean: the file holding your SSH public key (one line starting with ssh-ed25519), installed on the new server so you can sign in',
      },
      {
        flags: '--public-key <line>',
        field: 'publicKey',
        description: 'IONOS, Vultr, DigitalOcean: the SSH public key line itself, in place of --public-key-file',
      },
      {
        flags: '--monthly-usd <amount>',
        field: 'monthlyUsd',
        description: 'Monthly price before tax from host quote, including cents',
      },
      { flags: '--tax-usd <amount>', field: 'taxUsd', description: 'OVH US: the tax OVH told, including cents' },
      {
        flags: '--total-usd <amount>',
        field: 'totalUsd',
        description: 'OVH US: the most a month may cost with tax; above it nothing is bought',
      },
      {
        flags: '--address <name>',
        field: 'address',
        description: "OVH US: the web name callers' phone company uses, like calls.example.org",
      },
    ],
    ask: {
      field: 'address',
      question: "The web name callers' phone company will use, like calls.example.org: ",
      missing: "Name the web address callers' phone company will use: --address calls.example.org",
      when: rentNeedsAddress,
    },
  });
  registerOperationCommand(host, hostInspect, { name: 'inspect', arguments: [serviceName], options: [provider] });
  registerOperationCommand(host, hostRelease, { name: 'release', arguments: [serviceName], options: [provider] });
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
  registerOperationCommand(where, wherePackOperation, {
    name: 'pack',
    options: [
      { flags: '--to <dir>', field: 'to', description: 'a private folder the copy goes into' },
      { flags: '--keep', field: 'keep', description: 'go on answering here; the copy leaves the phone numbers alone' },
    ],
  });
  registerOperationCommand(where, whereUnpackOperation, {
    name: 'unpack',
    options: [{ flags: '--from <dir>', field: 'from', description: 'the folder cardea where pack named' }],
  });
  registerOperationCommand(where, whereAnswerOperation, { name: 'answer' });
  const model = where.command('model').description('The model a receptionist uses, where it runs.');
  registerOperationCommand(model, whereModelCheckOperation, { name: 'check', arguments: [SLUG] });
}
