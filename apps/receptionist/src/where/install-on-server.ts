// A rented server made into one that answers calls (PANT-3688): what an operator does by hand with
// the server installer (docs/install-server.md), done for them right after the order, each step shown.
//
//   1. log in once and put this machine's SSH key there (OpenSSH asks the fingerprint and password);
//   2. copy the server installer there, and a release archive with its signature and its `install` file when
//      one is given (both installers are release files, checked against the list this release names);
//   3. run it: Cardea as its own user started at boot, Caddy with a certificate, a firewall, signed updates;
//   4. copy the receptionist there without secrets and take it in with `cardea where receive`;
//   5. name the web address there: `cardea public-address set` asks the person to approve it (D41);
//   6. look once whether that address answers, and say plainly whether callers' phone company can reach it.
//
// No secret crosses: the backup excludes every secret value, and the server makes its own operator token.
import { randomBytes } from 'node:crypto';
import { accessSync, constants, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Registry } from '@cardea/conversation';
import { mkdirPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { backupReceptionist } from '../lifecycle/backup-restore.js';
import { originOf } from '../public-address/service.js';
import type { Slug } from '../store/slug.js';
import { prepareServer, type Run } from './bootstrap.js';
import { type HostShell, shQuote } from './host.js';
import { detail, MoveError, REMOTE_PORT, step, TUNNEL_PORT } from './move.js';

/** Where install-server keeps what it is handed to take in; the cardea user can read it. */
const MOVES = '/var/lib/cardea/moves';
/** Long enough for the packages, Node, Caddy and Cardea to download on a slow line. */
const INSTALL_TIMEOUT_MS = 30 * 60_000;
/** A release archive's name, as install-server's --from takes it. */
const RELEASE_NAME = /^cardea-[0-9A-Za-z.+-]+\.tar\.gz$/;

export interface InstallOnServerInput {
  slug: Slug;
  /** The SSH destination: the user `debian` at the host, like vps-1234.vps.ovh.us. */
  host: string;
  /** The web name callers' phone company will use, like calls.example.org. */
  address: string;
  /** What `serverInstallKit` found, when the caller asked before it ordered the server. */
  kit?: ServerInstallKit;
}

/** What an install needs from this machine, in hand and checked before a server is paid for or touched. */
export interface ServerInstallKit {
  /** The bytes of the server installer, the ones this release names. */
  installer: Uint8Array;
}

export interface InstallOnServerResult {
  /** Whether https://<address> answered the first check. */
  answering: boolean;
  /** The public address state the server reported, or `unknown` when it did not say. */
  state: string;
  /** The secrets to type in on the server, as `<adapter>:<name>`; never a value. */
  secrets_to_enter: string[];
  lines: string[];
}

export interface InstallOnServerDeps {
  ssh(host: string): HostShell;
  /** This machine, for `tar`. */
  local: HostShell;
  adapters?: Registry;
  /** The bytes of the server installer, already checked. */
  installer(): Promise<Uint8Array>;
  /** A release archive on this machine (its `.sig` beside it), for a repository with no published release. */
  release?: string;
  /** Runs a program at the person's terminal: the first login and the approval of the web name. */
  terminal: Run;
  /** Shows each step as it happens. */
  say?(line: string): void;
}

/** How to finish by hand when a step stopped: docs/install-server.md, then the web name and its check. */
export function byHand(host: string, address: string): string {
  return `Copy the install-server file of your release to ${host} and run sudo bash install-server there (docs/install-server.md), then ssh -t ${host} sudo cardea public-address set ${address} and ssh -t ${host} sudo cardea public-address check.`;
}

interface CheckView {
  state?: unknown;
  records?: unknown;
}

/** The DNS records to make, as `A calls.example.org → 192.0.2.1`. */
function records(view: CheckView): string[] {
  if (!Array.isArray(view.records)) return [];
  return view.records.flatMap((record: { type?: unknown; name?: unknown; value?: unknown }) =>
    typeof record?.type === 'string' && typeof record.name === 'string' && typeof record.value === 'string'
      ? [`${record.type} ${record.name} → ${record.value}`]
      : [],
  );
}

/**
 * Everything the install takes from this machine, checked: the server installer this release names, and a
 * release archive that was handed over with its signature beside it. A rental asks for it before the order,
 * so a server that could not be installed is never paid for. Throws a MoveError that says what is missing.
 */
export async function serverInstallKit(
  deps: Pick<InstallOnServerDeps, 'installer' | 'release'>,
): Promise<ServerInstallKit> {
  if (deps.release !== undefined) {
    if (!RELEASE_NAME.test(basename(deps.release)))
      throw new MoveError(`${deps.release} is not a Cardea release archive (cardea-x.y.z.tar.gz).`);
    for (const file of [deps.release, `${deps.release}.sig`]) {
      try {
        accessSync(file, constants.R_OK);
      } catch {
        throw new MoveError(`Could not read ${file}: a release archive needs its .sig beside it.`);
      }
    }
  }
  return { installer: await deps.installer() };
}

export async function installOnServer(
  home: HomePath,
  input: InstallOnServerInput,
  deps: InstallOnServerDeps,
): Promise<InstallOnServerResult> {
  const { slug, host, address } = input;
  const url = originOf(address);
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    deps.say?.(line);
  };
  // In hand and checked before the first login: a wrong or missing installer leaves the server untouched.
  const { installer } = input.kit ?? (await serverInstallKit(deps));

  // 1. The first login.
  say(`1/6 Logging in to ${host} to put your SSH key there; check the fingerprint OVH shows and type its password.`);
  try {
    prepareServer(host, deps.terminal);
  } catch {
    throw new MoveError(`Could not put your SSH key on ${host}. Run ssh-copy-id ${host} and check it logs in.`);
  }
  const shell = deps.ssh(host);

  // 2. The installer, and the release it installs when there is no published one to download.
  say(`2/6 Copying the server installer to ${host}.`);
  await step(shell, 'copying install-server', ['sh', '-c', 'umask 077; cat > install-server'], installer);
  const from: string[] = [];
  if (deps.release !== undefined) {
    const name = basename(deps.release);
    for (const [file, what] of [
      [deps.release, 'copying the release'],
      [`${deps.release}.sig`, 'copying its signature'],
    ] as const) {
      let bytes: Uint8Array;
      try {
        bytes = readFileSync(file);
      } catch {
        throw new MoveError(`Could not read ${file}: a release archive needs its .sig beside it.`);
      }
      await step(shell, what, ['sh', '-c', 'umask 077; cat > "$1"', 'sh', basename(file)], bytes);
    }
    // The server installer runs the `install` of the archive's own release. A copy beside the archive goes along,
    // so the server downloads nothing for it. It is not judged here: the archive may be of another version than
    // this program, and the server installer uses the file only when its SHA-256 is the one the signed archive names.
    let beside: Uint8Array | undefined;
    try {
      beside = readFileSync(join(dirname(deps.release), 'install'));
    } catch {
      beside = undefined;
    }
    if (beside !== undefined) await step(shell, 'copying install', ['sh', '-c', 'umask 077; cat > install'], beside);
    from.push('--from', name);
  }

  // 3. The install itself.
  say(
    `3/6 Running install-server on ${host}: Cardea started at boot, a web server with a certificate, a firewall, signed updates. This takes a few minutes.`,
  );
  const ran = await shell.run(['sh', '-c', 'exec sudo -n bash install-server "$@"', 'sh', ...from], {
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  if (ran.code !== 0) {
    const noRelease = /found no published release/.test(ran.stderr);
    throw new MoveError(
      noRelease
        ? `install-server found no published release to download on ${host}. Give one with CARDEA_SERVER_RELEASE=<cardea-x.y.z.tar.gz> (its .sig beside it) and install by hand: ${byHand(host, address)}`
        : `install-server failed on ${host} (exit ${ran.code})${detail(ran)}. ${byHand(host, address)}`,
    );
  }
  for (const line of ran.stdout.split('\n'))
    if (line.startsWith('cardea-server: ')) say(`  ${line.slice('cardea-server: '.length)}`);

  // 4. The receptionist, without secrets.
  say(`4/6 Copying ${slug} to ${host}, without its secrets.`);
  const scratch = join(home, `.install-${randomBytes(6).toString('hex')}`);
  mkdirPrivate(scratch);
  let secrets: string[];
  try {
    const backup = await backupReceptionist(home, {
      slug,
      to: join(scratch, 'backup'),
      receptionistOnly: true,
      via: 'cli',
      ...(deps.adapters ? { adapterRegistry: deps.adapters } : {}),
    });
    if (!backup.ok) throw new MoveError(backup.reason);
    const archive = join(scratch, 'settings.tar.gz');
    const packed = await deps.local.run(['tar', '-czf', archive, '-C', backup.backupDir, '.']);
    if (packed.code !== 0) throw new MoveError(`Could not pack the settings of ${slug}${detail(packed)}.`);
    await step(
      shell,
      'copying the settings',
      [
        'sh',
        '-c',
        `set -e; d=${MOVES}/"$1"; sudo -n rm -rf "$d"; sudo -n install -d -m 0700 -o cardea -g cardea ${MOVES} "$d"; sudo -n tar -xzf - -C "$d"; sudo -n chown -R cardea:cardea "$d"`,
        'sh',
        slug,
      ],
      readFileSync(archive),
    );
    const received = await step(shell, 'taking in the settings', [
      'sh',
      '-c',
      `set -e; d=${MOVES}/"$1"; sudo -n cardea where receive --from "$d" --json; sudo -n rm -rf "$d"`,
      'sh',
      slug,
    ]);
    try {
      const parsed = JSON.parse(received.stdout) as { required_secrets?: unknown };
      secrets = Array.isArray(parsed.required_secrets) ? parsed.required_secrets.map(String) : [];
    } catch {
      throw new MoveError(`${host} did not report taking in ${slug}.`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  // 5. The web name: a D41 change, so the person approves it there.
  say(`5/6 Naming ${url} on ${host}; type what it asks to approve it.`);
  const named = deps.terminal('ssh', [
    '-t',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=15',
    '--',
    host,
    `sudo cardea public-address set ${shQuote(address)}`,
  ]);
  if (!named) say(`  The name was not approved. Run ssh -t ${host} sudo cardea public-address set ${address}`);

  // 6. The first check.
  const checked = await shell.run(['sh', '-c', 'sudo -n cardea public-address check --json']);
  let view: CheckView = {};
  try {
    view = checked.code === 0 ? (JSON.parse(checked.stdout) as CheckView) : {};
  } catch {}
  const state = typeof view.state === 'string' ? view.state : 'unknown';
  const answering = state === 'answers';
  const again = `ssh -t ${host} sudo cardea public-address check`;
  const make = records(view);
  say(
    answering
      ? `6/6 ${url} answers: callers' phone company can reach this server.`
      : make.length > 0 && (state === 'dns_missing' || state === 'dns_wrong')
        ? `6/6 ${url} does not answer yet, so no call can arrive. Make the DNS record ${make.join(' and ')} where you bought the name, then run ${again}`
        : `6/6 ${url} does not answer yet, so no call can arrive. Once its DNS record points at ${host.replace(/^[^@]*@/, '')}, run ${again}`,
  );

  // What is left: the keys, typed in there, and the operator's page through a tunnel.
  const capabilities = new Set<string>();
  for (const entry of secrets) {
    const capability = deps.adapters?.get(entry.slice(0, entry.indexOf(':')))?.capability;
    if (capability !== undefined) capabilities.add(capability);
  }
  if (secrets.length > 0)
    lines.push(
      `${slug} stays blocked on ${host} until its keys are typed in there (${secrets.join(', ')}):`,
      ...[...capabilities].map((capability) => `  ssh -t ${host} sudo cardea settings wizard ${slug} ${capability}`),
      `  then ssh -t ${host} sudo cardea doctor`,
    );
  else lines.push(`Run ssh -t ${host} sudo cardea doctor to unblock ${slug} there.`);
  lines.push(
    `The operator's page stays on the server: ssh -N -L ${TUNNEL_PORT}:127.0.0.1:${REMOTE_PORT} ${host}, then ssh -t ${host} sudo cardea ui pair and open http://127.0.0.1:${TUNNEL_PORT}/ui/`,
    `The copy of ${slug} on this machine is unchanged; once the server's copy answers, let it take the calls with ssh -t ${host} sudo cardea where answer.`,
  );
  return { answering, state, secrets_to_enter: secrets, lines };
}
