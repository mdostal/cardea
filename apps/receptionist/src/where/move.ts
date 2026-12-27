// Moving a receptionist to the operator's own server (s11-where-it-runs, D75). It is a D41 operation:
// it changes where the receptionist's calls and secrets live, so it runs only once a person approves
// it at the terminal. Every step goes through a `HostShell`, over the SSH the operator already uses:
//
//   1. look at the host: Node 24.15 or newer with npm, or Podman, and a systemd user manager;
//   2. copy this checkout's source there and build it (Node) or build its image (Podman);
//   3. copy the receptionist's settings: a backup without secrets (`receptionist backup`), restored
//      there by `cardea where receive`, which leaves it blocked until its secrets are typed in there;
//   4. start Cardea there as a user service and wait for its health check;
//   5. say where the operator listener is (loopback on the server) and how to reach it.
//
// No secret crosses: the backup excludes `secrets.env` and every secret value, and the server makes
// its own operator token. Nothing on this machine is removed; the operator decides that afterwards.
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Registry } from '@cardea/conversation';
import { checkNodeVersion, MIN_NODE_VERSION } from '../cli/node-version.js';
import { mkdirPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { backupReceptionist } from '../lifecycle/backup-restore.js';
import type { Slug } from '../store/slug.js';
import { HEAL_APP } from '../update/target.js';
import { type HostResult, type HostShell, SSH_CONNECT_FAILED, shQuote } from './host.js';
import {
  CONTAINER_NAME,
  homePath,
  installService,
  literalPath,
  NO_USER_MANAGER,
  type ServiceKind,
  type ServiceLayout,
  type ServiceView,
} from './service.js';

/** Where Cardea lives on the server, below the SSH user's home. */
export const REMOTE_BASE = '.local/share/cardea';
/** The operator port of the server's Cardea; its listener stays on the server's loopback. */
export const REMOTE_PORT = 8752;
/** The local port the suggested SSH tunnel uses, so it does not collide with a Cardea on this machine. */
export const TUNNEL_PORT = 18752;

export type ServerRuntime = 'node' | 'podman';

export interface MoveInput {
  slug: Slug;
  host: string;
}

export interface MoveResult {
  receptionist: string;
  host: string;
  runtime: ServerRuntime;
  service: ServiceView;
  /** Whether the server's Cardea answered its health check. */
  answering: boolean;
  /** The operator listener, as seen on the server. */
  operator_address: string;
  /** The command that reaches it from this machine. */
  reach: string;
  /** The secrets to type in on the server, as `<adapter>:<name>`; never a value. */
  secrets_to_enter: string[];
  lines: string[];
}

export interface MoveDeps {
  /** A shell on `host`; production gives `sshShell`. */
  ssh(host: string): HostShell;
  /** A shell on this machine, for `git archive` and `tar`. */
  local: HostShell;
  /** The adapter registry: which secrets a receptionist's adapters need, and their capabilities. */
  adapters?: Registry;
  /** The version the image is tagged with. */
  version: string;
  /** Packs this checkout's source as a gzipped tar; production runs `git archive` on the checkout. */
  packSource?(scratch: string): Promise<Uint8Array>;
}

export class MoveError extends Error {
  override name = 'MoveError';
}

/** The approval's described change: fixed words and the validated input only. */
export function moveSummary(input: { slug: string; host: string }): string {
  return `Move receptionist ${input.slug} to ${input.host}: install Cardea there over SSH, copy its settings without secrets, and start it as a user service.`;
}

/** What `look` learns of a host. */
export interface HostFacts {
  node?: string;
  nodeVersion?: string;
  npm: boolean;
  podman: boolean;
  systemd: boolean;
}

export const PROBE = [
  'printf "node=%s\\n" "$(command -v node 2>/dev/null)"',
  'printf "node_version=%s\\n" "$(node --version 2>/dev/null)"',
  'printf "npm=%s\\n" "$(command -v npm 2>/dev/null)"',
  'printf "podman=%s\\n" "$(podman --version 2>/dev/null)"',
  'if systemctl --user show-environment >/dev/null 2>&1; then echo systemd=yes; else echo systemd=no; fi',
].join('\n');

/** Reads the probe's `key=value` lines. */
export function parseFacts(stdout: string): HostFacts {
  const values = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) values.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const node = values.get('node');
  const nodeVersion = values.get('node_version');
  return {
    ...(node ? { node } : {}),
    ...(nodeVersion ? { nodeVersion } : {}),
    npm: (values.get('npm') ?? '') !== '',
    podman: (values.get('podman') ?? '') !== '',
    systemd: values.get('systemd') === 'yes',
  };
}

/** How Cardea runs on a host with these facts: Node first, then Podman; or why it cannot. */
export function chooseRuntime(facts: HostFacts, where: string): { runtime: ServerRuntime } | { problem: string } {
  if (!facts.systemd) return { problem: `${where} ${NO_USER_MANAGER}.` };
  const nodeOk =
    facts.node !== undefined &&
    facts.nodeVersion !== undefined &&
    facts.npm &&
    checkNodeVersion(facts.nodeVersion, MIN_NODE_VERSION).ok;
  if (nodeOk) return { runtime: 'node' };
  if (facts.podman) return { runtime: 'podman' };
  const found = facts.nodeVersion === undefined ? 'no Node' : `Node ${facts.nodeVersion.replace(/^v/, '')}`;
  return {
    problem: `${where} has neither Node ${MIN_NODE_VERSION} or newer with npm nor Podman (found ${found}). Install one of them there and run the move again.`,
  };
}

export function detail(result: HostResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ').slice(0, 400);
  return text === '' ? '' : `: ${text}`;
}

export async function step(
  shell: HostShell,
  what: string,
  argv: readonly string[],
  input?: Uint8Array | string,
  timeoutMs?: number,
) {
  const result = await shell.run(argv, {
    ...(input === undefined ? {} : { input }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (result.code === SSH_CONNECT_FAILED) {
    throw new MoveError(
      `Could not reach ${shell.where} over SSH while ${what}. Check that "ssh ${shell.where} true" works without a password prompt (a key or an agent) and that its host key is known.`,
    );
  }
  if (result.code !== 0)
    throw new MoveError(`${what} failed on ${shell.where} (exit ${result.code})${detail(result)}.`);
  return result;
}

/** The repository root of this checkout: four levels above this file in `src/` and in `dist/`. */
export function checkoutRoot(): string {
  return fileURLToPath(new URL('../../../../', import.meta.url));
}

/** `git archive` of the checkout's HEAD, written to `scratch` and read back. */
export function gitArchive(local: HostShell, root: string = checkoutRoot()) {
  return async (scratch: string): Promise<Uint8Array> => {
    const file = join(scratch, 'cardea-src.tar.gz');
    const result = await local.run(['git', '-C', root, 'archive', '--format=tar.gz', '-o', file, 'HEAD']);
    if (result.code !== 0) {
      throw new MoveError(
        `Could not pack Cardea's source with git archive (exit ${result.code})${detail(result)}. Run the move from a git checkout of Cardea.`,
      );
    }
    return readFileSync(file);
  };
}

const BASE = `"$HOME/${REMOTE_BASE}"`;

/** The source unpacked into `app.new`, built, then swapped in for `app`. */
function installScript(runtime: ServerRuntime): string {
  const build =
    runtime === 'node'
      ? [
          'export PATH="$1:$PATH"',
          'cd app.new',
          'npm ci --ignore-scripts --no-audit --no-fund',
          'npm run build --workspace @cardea/conversation --workspace @cardea/receptionist',
          'cd ..',
        ]
      : ['podman build -t "$1" app.new'];
  return [
    'set -e',
    `cd ${BASE}`,
    'rm -rf app.new',
    'mkdir app.new',
    'tar -xzf cardea-src.tar.gz -C app.new',
    ...build,
    'rm -rf app.old',
    'if [ -d app ]; then mv app app.old; fi',
    'mv app.new app',
    'rm -f cardea-src.tar.gz',
  ].join('\n');
}

/** Runs `cardea where receive` there; prints its JSON result. */
function receiveScript(runtime: ServerRuntime): string {
  const run =
    runtime === 'node'
      ? 'CARDEA_HOME="$b/home" "$1" "$b/app/apps/receptionist/dist/cli/main.js" where receive --from "$b/incoming/$2" --json'
      : 'podman run --rm --userns=keep-id:uid=10001,gid=10001 -v "$b/home:/data:Z" -v "$b/incoming:/incoming:ro,Z" "$1" where receive --from "/incoming/$2" --json';
  return ['set -e', `b=${BASE}`, 'umask 077', 'mkdir -p "$b/home"', run, 'rm -rf "$b/incoming/$2"'].join('\n');
}

/** The `cardea` the operator runs on the server: the same CLI, on the server's own home. */
export function wrapperScript(runtime: ServerRuntime, node?: string): string {
  const body =
    runtime === 'node'
      ? [
          `b="$HOME/${REMOTE_BASE}"`,
          // An update killed between its two folder moves leaves no app: put app.old back first.
          `(cd "$b" && { ${HEAL_APP}; }) 2>/dev/null || true`,
          `CARDEA_HOME="$b/home" exec ${shQuote(node ?? 'node')} "$b/app/apps/receptionist/dist/cli/main.js" "$@"`,
        ]
      : [
          `if [ -t 0 ]; then exec podman exec -it ${CONTAINER_NAME} cardea "$@"; fi`,
          `exec podman exec -i ${CONTAINER_NAME} cardea "$@"`,
        ];
  return ['#!/bin/sh', '# Written by Cardea (where.move): the cardea command of this server.', ...body, ''].join('\n');
}

/** The command that runs `cardea <args>` on the server from this machine. */
export function onServer(host: string, args: string): string {
  // An SSH command starts in the home folder there, so the relative path is the one under it.
  return `ssh -t ${host} ${REMOTE_BASE}/bin/cardea ${args}`;
}

export const HEALTH_JS =
  'fetch("http://127.0.0.1:"+process.argv[1]+"/health").then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))';

function healthScript(runtime: ServerRuntime): string {
  const once =
    runtime === 'node'
      ? '"$1" -e "$3" "$2" >/dev/null 2>&1'
      : `podman healthcheck run ${CONTAINER_NAME} >/dev/null 2>&1`;
  return [
    'i=0',
    'while [ "$i" -lt 30 ]; do',
    `  if ${once}; then exit 0; fi`,
    '  i=$((i+1))',
    '  sleep 1',
    'done',
    'exit 1',
  ].join('\n');
}

/** Moves `input.slug` to `input.host` as described above. Throws a `MoveError` naming the step that failed. */
export async function moveReceptionist(home: HomePath, input: MoveInput, deps: MoveDeps): Promise<MoveResult> {
  const shell = deps.ssh(input.host);
  const lines: string[] = [];

  // 1. The host.
  const facts = parseFacts((await step(shell, 'looking at the host', ['sh', '-c', PROBE])).stdout);
  const chosen = chooseRuntime(facts, input.host);
  if ('problem' in chosen) throw new MoveError(chosen.problem);
  const { runtime } = chosen;
  const node = facts.node;
  const image = `localhost/cardea:${deps.version}`;
  lines.push(
    runtime === 'node'
      ? `${input.host} has Node ${facts.nodeVersion?.replace(/^v/, '')}: Cardea runs there as a systemd user service.`
      : `${input.host} has Podman: Cardea runs there as a Podman container started by a systemd user service.`,
  );

  const scratch = join(home, `.move-${randomBytes(6).toString('hex')}`);
  mkdirPrivate(scratch);
  try {
    // 2. Cardea itself.
    const source = await (deps.packSource ?? gitArchive(deps.local))(scratch);
    await step(
      shell,
      'copying the source',
      ['sh', '-c', `umask 077; mkdir -p ${BASE} && cat > ${BASE}/cardea-src.tar.gz`],
      source,
    );
    await step(shell, runtime === 'node' ? 'building Cardea' : 'building the image', [
      'sh',
      '-c',
      installScript(runtime),
      'sh',
      runtime === 'node' ? (node ?? '').replace(/\/[^/]*$/, '') : image,
    ]);
    lines.push(`Installed Cardea ${deps.version} in $HOME/${REMOTE_BASE}/app on ${input.host}.`);

    // 3. The receptionist's settings, without secrets.
    const backup = await backupReceptionist(home, {
      slug: input.slug,
      to: join(scratch, 'backup'),
      receptionistOnly: true,
      via: 'cli',
      ...(deps.adapters ? { adapterRegistry: deps.adapters } : {}),
    });
    if (!backup.ok) throw new MoveError(backup.reason);
    const archive = join(scratch, 'settings.tar.gz');
    const packed = await deps.local.run(['tar', '-czf', archive, '-C', backup.backupDir, '.']);
    if (packed.code !== 0) throw new MoveError(`Could not pack the settings of ${input.slug}${detail(packed)}.`);
    await step(
      shell,
      'copying the settings',
      [
        'sh',
        '-c',
        `set -e; d=${BASE}/incoming/"$1"; rm -rf "$d"; umask 077; mkdir -p "$d"; tar -xzf - -C "$d"`,
        'sh',
        input.slug,
      ],
      readFileSync(archive),
    );
    const received = await step(shell, 'restoring the settings', [
      'sh',
      '-c',
      receiveScript(runtime),
      'sh',
      runtime === 'node' ? (node ?? 'node') : image,
      input.slug,
    ]);
    let secrets: string[];
    try {
      const parsed = JSON.parse(received.stdout) as { required_secrets?: unknown };
      secrets = Array.isArray(parsed.required_secrets) ? parsed.required_secrets.map(String) : [];
    } catch {
      throw new MoveError(`The server did not report the restore of ${input.slug}; run the move again.`);
    }
    lines.push(`Copied the settings of ${input.slug} to ${input.host}, without its secrets.`);

    // The server's own `cardea` command.
    await step(
      shell,
      'writing the cardea command',
      ['sh', '-c', `set -e; umask 077; mkdir -p ${BASE}/bin; cat > ${BASE}/bin/cardea; chmod 700 ${BASE}/bin/cardea`],
      wrapperScript(runtime, node),
    );

    // 4. The service.
    const kind: ServiceKind = runtime === 'node' ? 'systemd' : 'podman';
    const layout: ServiceLayout =
      runtime === 'node'
        ? {
            home: homePath(`${REMOTE_BASE}/home`),
            node: literalPath(node ?? ''),
            cli: homePath(`${REMOTE_BASE}/app/apps/receptionist/dist/cli/main.js`),
          }
        : { home: homePath(`${REMOTE_BASE}/home`), image, port: REMOTE_PORT };
    const installed = await installService(shell, kind, layout);
    lines.push(...installed.lines);
    const health = await shell.run([
      'sh',
      '-c',
      healthScript(runtime),
      'sh',
      node ?? 'node',
      String(REMOTE_PORT),
      HEALTH_JS,
    ]);
    const answering = health.code === 0;
    lines.push(
      answering
        ? `Cardea answers on ${input.host}.`
        : `Cardea did not answer its health check on ${input.host} within 30 seconds; look at journalctl --user -u cardea.service there.`,
    );

    // 5. Where it is, and what is left to do.
    const capabilities = new Map<string, string>();
    for (const entry of secrets) {
      const adapter = entry.slice(0, entry.indexOf(':'));
      const capability = deps.adapters?.get(adapter)?.capability;
      if (capability !== undefined) capabilities.set(capability, adapter);
    }
    if (secrets.length > 0) {
      lines.push(
        `${input.slug} stays blocked on ${input.host} until its secrets are typed in there (${secrets.join(', ')}):`,
        ...[...capabilities.keys()].map(
          (capability) => `  ${onServer(input.host, `settings wizard ${input.slug} ${capability}`)}`,
        ),
        `  then ${onServer(input.host, 'doctor')}`,
      );
    } else {
      lines.push(`Run ${onServer(input.host, 'doctor')} to unblock ${input.slug} there.`);
    }
    lines.push(
      `The server made its own operator token: ${onServer(input.host, 'token show --header-file <file>')} writes it into a file there.`,
      `The copy of ${input.slug} on this machine is unchanged and still answers; once the server's copy is ready, remove it here with cardea receptionist remove ${input.slug}.`,
      `Only one copy answers a phone number: after that, let the server's copy answer with ${onServer(input.host, 'where answer')}.`,
    );
    return {
      receptionist: input.slug,
      host: input.host,
      runtime,
      service: installed.service,
      answering,
      operator_address: `http://127.0.0.1:${REMOTE_PORT} on ${input.host}`,
      reach: `ssh -N -L ${TUNNEL_PORT}:127.0.0.1:${REMOTE_PORT} ${input.host}, then http://127.0.0.1:${TUNNEL_PORT}/ui/`,
      secrets_to_enter: secrets,
      lines,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
