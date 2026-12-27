// First login to a newly delivered Debian VPS. OpenSSH owns the fingerprint and password
// prompts. Never collect a login password in wizard answers or send it through the provider.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sshHostProblem } from './host.js';

/** Runs a program at the person's terminal, its prompts theirs; false when it failed or there is no terminal. */
export type Run = (program: string, args: string[]) => boolean;
export const terminal: Run = (program, args) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  return spawnSync(program, args, { stdio: 'inherit', timeout: 300000 }).status === 0;
};

/** Puts this machine's SSH key on `host`: the person checks its fingerprint and types its password once. */
export function prepareServer(host: string, run: Run = terminal): void {
  if (sshHostProblem(host)) throw new Error('Invalid SSH destination.');
  const key = join(homedir(), '.ssh', 'id_ed25519.pub');
  if (!run('ssh-copy-id', ['-i', key, '-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=15', host]))
    throw new Error('Could not install the SSH key.');
}
