// `scripts/own-server-check` (PANT-2788, S11.09 live part): `cardea where move` against a real SSH host.
// The host is a container started for the run (own-server/Containerfile): Debian with Node 24, npm, an SSH
// server and a systemd user manager for its user `cardea`. Nothing is faked from there on:
//
//   1. the built `cardea init` sets up a scratch install that chooses "your own server", with a hosted
//      model whose key is a sentinel; the move waits for approval at the terminal;
//   2. the approval is given as a person at the terminal would, through the CLI program and the real
//      composition root (no CARDEA_TEST), so the move runs over this machine's `ssh` and `git archive`;
//   3. the server must answer its health check, run Cardea as a user service, hold the receptionist
//      blocked until its key is typed in there, and contain neither the key nor this install's
//      operator token anywhere in its user's home.
//
// The SSH key, known_hosts and config are made in the run's scratch directory; an `ssh` first on PATH
// points this machine's ssh at that config, so the operator's own SSH set-up is never read or changed.
// The container is removed at the end; its image is kept as a cache. CARDEA_OWN_SERVER_RECORD=1 writes
// the result to docs/live-checks.yaml (check s11-09-own-server).
import { execFile } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliWiring } from '../../src/cli/services.js';
import { operations } from '../../src/operations/index.js';
import { cleanups, runCli, scratchDir } from '../e2e/binary-rig.js';
import { writeLedger } from './ledger.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const ENGINE = process.env.CARDEA_OWN_SERVER_ENGINE ?? 'docker';
const IMAGE = 'localhost/cardea-own-server-host:1';
const HOST = 'cardea-own-server';
/** A hosted model key that must never reach the server. */
const SENTINEL_KEY = 'sk-test-own-server-sentinel-7f3a9c';

interface Run {
  code: number;
  out: string;
  err: string;
}

function run(argv: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((done) => {
    const child = execFile(
      argv[0] as string,
      argv.slice(1),
      { encoding: 'utf8', timeout: opts.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024 },
      (error, out, err) => done({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
    child.stdin?.end(opts.input ?? '');
  });
}

async function must(argv: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<string> {
  const result = await run(argv, opts);
  if (result.code !== 0) {
    throw new Error(`${argv.slice(0, 3).join(' ')} failed (exit ${result.code}): ${result.err.slice(-2000)}`);
  }
  return result.out;
}

async function until(what: string, check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${timeoutMs / 1000} s`);
    await new Promise((done) => setTimeout(done, 1000));
  }
}

/** The example answers without their model, for an install that moves to `HOST` with a hosted model. */
function answers(dir: string): string {
  const example = readFileSync(join(repoRoot, 'answers.example.yaml'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#') && !/^(adapters\.llm|llm\.)/.test(line));
  const key = join(dir, 'model.key');
  writeFileSync(key, `${SENTINEL_KEY}\n`, { mode: 0o600 });
  const file = join(dir, 'answers.yaml');
  writeFileSync(
    file,
    [
      ...example,
      'adapters.llm: llm.openai',
      'llm.openai.model: gpt-5.4-mini',
      `llm.openai.API_KEY_FILE: ${key}`,
      'where.place: own-server',
      `where.ssh_host: ${HOST}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  return file;
}

it('scripts/own-server-check: cardea moves a receptionist to its own server over SSH', async () => {
  const root = scratchDir('cardea-own-server-');
  const home = join(root, 'home');
  const date = new Date().toISOString().slice(0, 10);
  let passed = false;
  try {
    // The server.
    await must([ENGINE, 'build', '-t', IMAGE, join(import.meta.dirname, 'own-server')], { timeoutMs: 900_000 });
    const name = `cardea-own-server-${process.pid}`;
    const systemd =
      ENGINE === 'podman'
        ? ['--systemd=always']
        : ['--privileged', '--cgroupns=host', '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw'];
    await must([
      ENGINE,
      'run',
      '-d',
      '--name',
      name,
      ...systemd,
      '--tmpfs',
      '/run',
      '--tmpfs',
      '/run/lock',
      '-p',
      '127.0.0.1::22',
      IMAGE,
    ]);
    cleanups.push(async () => {
      await run([ENGINE, 'rm', '-f', name]);
    });
    const port = /:(\d+)\s*$/m.exec(await must([ENGINE, 'port', name, '22']))?.[1];
    expect(port, 'the SSH port of the server').toBeDefined();

    // This run's own SSH key, known host and config, and an `ssh` that uses them.
    const key = join(root, 'id_ed25519');
    await must(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'cardea-own-server-check', '-f', key]);
    await must(
      [
        ENGINE,
        'exec',
        '-i',
        name,
        'sh',
        '-c',
        'cat > /home/cardea/.ssh/authorized_keys && chown cardea:cardea /home/cardea/.ssh/authorized_keys && chmod 600 /home/cardea/.ssh/authorized_keys',
      ],
      { input: readFileSync(`${key}.pub`, 'utf8') },
    );
    const knownHosts = join(root, 'known_hosts');
    await until(
      'the SSH server starting',
      async () => {
        const scan = await run(['ssh-keyscan', '-p', port as string, '-T', '5', '127.0.0.1']);
        if (scan.code !== 0 || scan.out.trim() === '') return false;
        writeFileSync(knownHosts, scan.out, { mode: 0o600 });
        return true;
      },
      120_000,
    );
    const config = join(root, 'ssh_config');
    writeFileSync(
      config,
      [
        `Host ${HOST}`,
        '  HostName 127.0.0.1',
        `  Port ${port}`,
        '  User cardea',
        `  IdentityFile ${key}`,
        '  IdentitiesOnly yes',
        `  UserKnownHostsFile ${knownHosts}`,
        '  StrictHostKeyChecking yes',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    const realSsh = (await must(['sh', '-c', 'command -v ssh'])).trim();
    const bin = join(root, 'bin');
    await must(['mkdir', '-p', bin]);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nexec '${realSsh}' -F '${config}' "$@"\n`);
    chmodSync(join(bin, 'ssh'), 0o700);
    const path = `${bin}:${process.env.PATH ?? ''}`;
    const ssh = (command: string) =>
      run([join(bin, 'ssh'), '-o', 'BatchMode=yes', HOST, command], { timeoutMs: 60_000 });
    await until(
      "the server's user manager",
      async () => (await ssh('systemctl --user show-environment')).code === 0,
      120_000,
    );

    // 1. The install here, waiting to move.
    const env = { PATH: path, HOME: root, CARDEA_HOME: home };
    const init = await runCli(['init', '--answers', answers(root)], env, false);
    expect(init.code, init.err || init.out).toBe(0);
    const approval = /cardea approve (\S+?),?\s/.exec(init.out)?.[1];
    expect(approval, init.out).toBeDefined();
    const operatorToken = /^CARDEA_OPERATOR_TOKEN=(.+)$/m.exec(readFileSync(join(home, 'secrets.env'), 'utf8'))?.[1];
    expect(operatorToken).toBeDefined();

    // 2. A person at the terminal approves; the move runs over the real ssh.
    const saved = { PATH: process.env.PATH, CARDEA_TEST: process.env.CARDEA_TEST };
    process.env.PATH = path;
    delete process.env.CARDEA_TEST;
    const out: string[] = [];
    const err: string[] = [];
    let code = 0;
    try {
      const program = createProgram({
        registry: operations,
        services: cliWiring({ ...env }).services,
        env,
        isTerminal: true,
        ask: async (question) => (question.includes('"approve"') ? 'approve' : 'yes'),
        confirm: async () => true,
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
      });
      await program.parseAsync(['approve', approval as string, '--json'], { from: 'user' });
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.CARDEA_TEST !== undefined) process.env.CARDEA_TEST = saved.CARDEA_TEST;
    }
    expect(err.join(''), out.join('')).toBe('');
    expect(code).toBe(0);
    const printed = out.join('');
    const { output } = JSON.parse(printed.slice(printed.indexOf('\n{') + 1));

    // 3. Cardea runs there, the receptionist arrived blocked, and the operator listener is named.
    expect(output).toMatchObject({
      receptionist: 'example-studio',
      host: HOST,
      runtime: 'node',
      answering: true,
      operator_address: `http://127.0.0.1:8752 on ${HOST}`,
      service: { kind: 'systemd', active: true },
    });
    expect(output.secrets_to_enter).toContain('llm.openai:API_KEY');
    expect(printed).toContain(`http://127.0.0.1:8752 on ${HOST}`);
    const listed = await ssh('.local/share/cardea/bin/cardea receptionist list');
    expect(listed.code, listed.err).toBe(0);
    expect(listed.out).toMatch(/example-studio[^\n]*blocked/);

    // No secret crossed in clear: neither the model key nor this install's operator token is anywhere
    // in the server user's home (the source, the build, the settings and the server's own home).
    const found = await run(
      [
        ENGINE,
        'exec',
        '-i',
        name,
        'sh',
        '-c',
        'p=$(mktemp); cat > "$p"; grep -rlF -f "$p" /home/cardea; s=$?; rm -f "$p"; exit $s',
      ],
      { input: `${SENTINEL_KEY}\n${operatorToken}\n`, timeoutMs: 300_000 },
    );
    expect(found.code, `files holding a secret: ${found.out}`).toBe(1);
    passed = true;
  } finally {
    if (process.env.CARDEA_OWN_SERVER_RECORD === '1') {
      writeLedger(join(repoRoot, 'docs/live-checks.yaml'), {
        's11-09-own-server': {
          status: passed ? 'passed' : 'failed',
          date,
          evidence: 'scripts/own-server-check --record: cardea where move to a local container as the SSH host',
        },
      });
    }
  }
});
