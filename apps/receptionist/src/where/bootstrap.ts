// First login to a newly delivered Debian VPS. OpenSSH owns the fingerprint and password
// prompts. Never collect a login password in wizard answers or send it through the provider.
import { spawnSync } from 'node:child_process';
import { sshHostProblem } from './host.js';

/** Runs a program at the person's terminal, its prompts theirs; false when it failed or there is no terminal. */
export type Run = (program: string, args: string[]) => boolean;
export const terminal: Run = (program, args) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  return spawnSync(program, args, { stdio: 'inherit', timeout: 300000 }).status === 0;
};

/**
 * Puts the person's SSH key on `host`: they check its fingerprint and type its password once. Which key is
 * OpenSSH's choice, as for any `ssh-copy-id`: the keys their agent holds, else their newest public key.
 * Cardea names none and reads none.
 */
export function prepareServer(host: string, run: Run = terminal): void {
  if (sshHostProblem(host)) throw new Error('Invalid SSH destination.');
  if (!run('ssh-copy-id', ['-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=15', host]))
    throw new Error('Could not install the SSH key.');
}
