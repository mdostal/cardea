// B2.12: no command takes a secret as a flag value, so a secret never reaches a shell history or a
// process listing. A flag that names a file holding one (`--…-file`) is allowed.
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import { operations } from '../../src/operations/index.js';

const SECRET_NAME = /token|secret|key|pass|credential/i;
// A public key is made to be handed out; the operation behind the flag refuses anything that is not one
// Ed25519 public key line (D265).
const PUBLIC = new Set(['public-key']);

function commands(command: Command, path: string[] = []): { path: string; command: Command }[] {
  return [
    { path: path.join(' ') || command.name(), command },
    ...command.commands.flatMap((sub) => commands(sub, [...path, sub.name()])),
  ];
}

/** Every declared option of every command whose name looks secret-valued and does not end in `-file`. */
function secretFlagFindings(program: Command): string[] {
  return commands(program).flatMap(({ path, command }) =>
    command.options
      .filter((option) => {
        if (!option.required && !option.optional) return false; // boolean flags accept no value
        const names = [option.name(), option.long ?? '', option.short ?? ''];
        if (PUBLIC.has(option.name())) return false;
        return names.some((name) => SECRET_NAME.test(name)) && !option.name().endsWith('-file');
      })
      .map((option) => `${path}: ${option.flags}`),
  );
}

function program(): Command {
  return createProgram({
    registry: operations,
    services: cliServices(),
    env: {},
    stdout: () => undefined,
    stderr: () => undefined,
    setExitCode: () => undefined,
  });
}

describe('secret-valued flags (B2.12)', () => {
  it('no command declares a secret-valued flag', () => {
    const cli = program();
    const all = commands(cli);
    // The enumeration really reached the commands and their options.
    expect(all.map((c) => c.path)).toEqual(
      expect.arrayContaining(['init', 'receptionist add', 'receptionist list', 'start', 'version']),
    );
    const init = all.find((c) => c.path === 'init')?.command;
    expect(init?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(['--receptionist', '--brand', '--blurb', '--home', '--json', '--yes']),
    );
    expect(secretFlagFindings(cli)).toEqual([]);
  });

  it('flags a planted secret-valued option and allows one ending in -file', () => {
    const planted = new Command('cardea');
    const sub = planted.command('receptionist').command('connect');
    sub.option('--api-key <value>', 'planted');
    sub.option('--operator-token <value>', 'planted');
    sub.option('-p, --passphrase <value>', 'planted');
    sub.option('--credential <value>', 'planted');
    sub.option('--client-secret <value>', 'planted');
    sub.option('--token-file <path>', 'allowed');
    sub.option('--brand <name>', 'allowed');
    expect(secretFlagFindings(planted)).toEqual([
      'receptionist connect: --api-key <value>',
      'receptionist connect: --operator-token <value>',
      'receptionist connect: -p, --passphrase <value>',
      'receptionist connect: --credential <value>',
      'receptionist connect: --client-secret <value>',
    ]);
  });
});
