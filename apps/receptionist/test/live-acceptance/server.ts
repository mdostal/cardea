// The operator's own server for the live run of `scripts/live-acceptance` (PANT-2788, S11.09): a local
// Podman container (the test image of the companion repository, named by CARDEA_OPS_DIR) with sshd, a systemd user manager and
// Node 24. `cardea where move` reaches it with this machine's own `ssh`, as it reaches a rented server.
//
// Nothing is written outside the run's scratch directory: the key pair, the known-hosts file and an SSH
// config live there, and a one-line `ssh` wrapper in front of the real one adds `-F <config>`. The
// wrapper's folder goes first on PATH for the `cardea` that moves, so the host alias resolves to the
// container's published port. The container is removed when the run ends.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userService } from '../../src/service-manager/index.js';
import { freePort } from '../support/free-port.js';

/** The host alias the move is given; it exists only in the run's SSH config. */
export const SERVER_ALIAS = 'cardea-acceptance-server';
export const SERVER_IMAGE = 'localhost/cardea-acceptance-server:latest';

export interface Run {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Runs `argv` with no shell; `input` goes to its standard input. */
export function run(argv: string[], opts: { input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) {
  return new Promise<Run>((resolve) => {
    const [program, ...args] = argv;
    const child = spawn(program as string, args, { env: opts.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? 120_000);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-8192);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout: Buffer.alloc(0), stderr: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err });
    });
    child.stdin.end(opts.input ?? '');
  });
}

export interface ContainerServer {
  alias: string;
  /** Put first on PATH for the `cardea` that moves: its `ssh` knows the alias. */
  pathDir: string;
  /** Runs a command on the server as the SSH user, through the same wrapper. */
  ssh(command: string, timeoutMs?: number): Promise<Run>;
  close(): Promise<void>;
}

/** Builds the image (cached after the first run), starts the container and waits for its sshd. */
export async function containerServer(scratch: string, repoRoot: string): Promise<ContainerServer> {
  const dir = join(scratch, 'server-ssh');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = join(dir, 'id_ed25519');
  const made = await run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'cardea-live-acceptance', '-f', key]);
  if (made.code !== 0) throw new Error(`ssh-keygen failed: ${made.stderr}`);
  const pub = join(dir, 'authorized_keys');
  writeFileSync(pub, readFileSync(`${key}.pub`), { mode: 0o644 });

  // The image is a test image and is not in this repository: it is in the companion repository, named by
  // CARDEA_OPS_DIR (scripts/installers/live-acceptance-server there).
  const ops = process.env.CARDEA_OPS_DIR;
  const context = ops ? join(ops, 'scripts/installers/live-acceptance-server') : undefined;
  if (context === undefined || !existsSync(join(context, 'Containerfile'))) {
    throw new Error(
      'The test server image is not in this repository. Set CARDEA_OPS_DIR to a checkout of the companion repository (cardea-ops), which holds scripts/installers/live-acceptance-server/Containerfile.',
    );
  }
  const built = await run(['podman', 'build', '-q', '-t', SERVER_IMAGE, context], { timeoutMs: 900_000 });
  if (built.code !== 0) throw new Error(`building the server image failed: ${built.stderr}`);

  const port = await freePort();
  const name = `cardea-acceptance-${randomBytes(4).toString('hex')}`;
  const started = await run([
    'podman',
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '--systemd=always',
    '-p',
    `127.0.0.1:${port}:22`,
    '-v',
    `${pub}:/etc/ssh/authorized_keys/cardea:ro,Z`,
    SERVER_IMAGE,
  ]);
  if (started.code !== 0) throw new Error(`starting the server container failed: ${started.stderr}`);
  const close = async () => {
    await run(['podman', 'rm', '-f', '-t', '5', name], { timeoutMs: 60_000 });
  };

  const config = join(dir, 'config');
  writeFileSync(
    config,
    [
      `Host ${SERVER_ALIAS}`,
      '  HostName 127.0.0.1',
      `  Port ${port}`,
      '  User cardea',
      `  IdentityFile ${key}`,
      '  IdentitiesOnly yes',
      `  UserKnownHostsFile ${join(dir, 'known_hosts')}`,
      '  StrictHostKeyChecking accept-new',
      '  LogLevel ERROR',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  const real = (await run(['sh', '-c', 'command -v ssh'])).stdout.toString('utf8').trim();
  if (!real) {
    await close();
    throw new Error('ssh is not on PATH');
  }
  const pathDir = join(dir, 'bin');
  mkdirSync(pathDir, { mode: 0o700 });
  writeFileSync(join(pathDir, 'ssh'), `#!/bin/sh\nexec '${real}' -F '${config}' "$@"\n`);
  chmodSync(join(pathDir, 'ssh'), 0o700);

  const env = { ...process.env, PATH: `${pathDir}:${process.env.PATH ?? ''}` };
  const ssh = (command: string, timeoutMs = 120_000) =>
    run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', SERVER_ALIAS, command], { env, timeoutMs });
  const deadline = Date.now() + 120_000;
  for (;;) {
    const up = await ssh(`${userService.showEnvironment().join(' ')} >/dev/null && node --version`, 15_000);
    if (up.code === 0) break;
    if (Date.now() > deadline) {
      await close();
      throw new Error(`the server container did not answer over SSH within 120 s: ${up.stderr.trim()}`);
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
  return { alias: SERVER_ALIAS, pathDir, ssh, close };
}
