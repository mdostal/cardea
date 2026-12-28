// Sending a release to a server (PANT-3687): a server set up by `cardea where move` whose
// `update.source` is a folder gets the newest signed release of a folder here, over the SSH the
// operator already uses, so a private repository with no published release still keeps it up to date.
//
//   1. the newest release of the folder here is checked against this checkout's release keys: an
//      unsigned or damaged one is refused before anything is sent;
//   2. the server's Cardea says which version it runs and which folder it takes releases from
//      (`cardea update check` there); a folder holding a newer release, or a server already running a
//      newer one, is never replaced;
//   3. both files go to a hidden folder beside the release folder (`.cardea-incoming-<id>`), where the
//      server checks the digest and, with its own Node, the signature against its own release keys;
//   4. only then are they moved into the release folder, the signature first, so the hourly timer never
//      sees an archive without its signature. Any failure removes the hidden folder: the release folder
//      is as it was.
//
// Nothing is pushed into the running service: the server's own timer (update.mode auto) or a person's
// `cardea update apply --host` installs the release by the normal path.
import { createHash, type KeyObject, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type HostResult, type HostShell, SSH_CONNECT_FAILED } from '../where/host.js';
import { REMOTE_BASE } from '../where/move.js';
import { parseSource, releaseFiles } from './source.js';
import { verifyRelease } from './verify.js';
import { compareVersions, isVersion } from './version.js';

const ARCHIVE = /^cardea-(.+)\.tar\.gz$/;

export const SEND_OUTCOMES = ['sent', 'already_there', 'refused'] as const;
export type SendOutcome = (typeof SEND_OUTCOMES)[number];

export interface SendResult {
  outcome: SendOutcome;
  host: string;
  /** The release folder on the server, once known. */
  folder?: string;
  /** The release of the folder here. */
  version?: string;
  reason?: string;
  lines: string[];
}

export class SendError extends Error {
  override name = 'SendError';
}

/** The versions of the `cardea-<version>.tar.gz` files among `names`, oldest first. */
export function releaseVersions(names: readonly string[]): string[] {
  return names
    .map((name) => ARCHIVE.exec(name)?.[1])
    .filter((v): v is string => v !== undefined && isVersion(v))
    .sort(compareVersions);
}

/** The newest release of a folder here, read and checked against `keys`. */
export function localRelease(
  folder: string,
  keys: readonly KeyObject[],
): { version: string; archive: Buffer; signature: Buffer; digest: string } {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    throw new SendError(`the release folder ${folder} cannot be read here`);
  }
  const version = releaseVersions(names).at(-1);
  if (version === undefined) {
    throw new SendError(`${folder} holds no release (cardea-<version>.tar.gz); run scripts/release-sign.mjs first`);
  }
  const files = releaseFiles(version);
  const archive = readFileSync(join(folder, files.archive));
  let signature: Buffer | undefined;
  try {
    signature = readFileSync(join(folder, files.signature));
  } catch {
    signature = undefined;
  }
  const verdict = verifyRelease({ version, archive, signature }, keys);
  if (!verdict.ok) throw new SendError(`${verdict.reason}; nothing was sent`);
  // verifyRelease took the signature: it is defined here.
  return {
    version,
    archive,
    signature: signature as Buffer,
    digest: createHash('sha256').update(archive).digest('hex'),
  };
}

/**
 * Run on the server by its own Node: checks `<archive>` and `<signature>` as release `<version>` against
 * the Ed25519 keys in `<keys dir>`, as verify.ts does. Prints `signature ok` or the reason, and exits 1
 * on a refusal. It holds no `$` and no single quote, so it goes through ssh as one argument.
 */
export const VERIFY_JS = [
  'const c=require("node:crypto"),f=require("node:fs"),p=require("node:path");',
  'const [a,s,v,k]=process.argv.slice(1);',
  'let names=[];try{names=f.readdirSync(k).filter(n=>n.endsWith(".pem"))}catch{}',
  'const keys=[];for(const n of names){try{const x=c.createPublicKey(f.readFileSync(p.join(k,n)));if(x.asymmetricKeyType==="ed25519")keys.push(x)}catch{}}',
  'if(keys.length===0){console.log("no release signing key is trusted there");process.exit(1)}',
  'const archive=f.readFileSync(a);let sig=f.readFileSync(s);',
  'if(sig.length!==64){const t=sig.toString("utf8").trim();sig=/^[A-Za-z0-9+/]+={0,2}$/.test(t)?Buffer.from(t,"base64"):Buffer.alloc(0)}',
  'if(sig.length!==64){console.log("the signature is malformed");process.exit(1)}',
  'const m=Buffer.from("cardea release "+v+" sha256:"+c.createHash("sha256").update(archive).digest("hex")+"\\n","utf8");',
  'if(keys.some(x=>c.verify(null,m,x,sig))){console.log("signature ok")}else{console.log("not signed by a key the server trusts");process.exit(1)}',
].join('');

/** sh: the SHA-256 of the file "$1", with whichever tool the server has. */
const DIGEST = [
  'if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | cut -d" " -f1',
  'elif command -v shasum >/dev/null 2>&1; then shasum -a 256 < "$1" | cut -d" " -f1',
  'else openssl dgst -sha256 -r < "$1" | cut -d" " -f1; fi',
].join('\n');

function detail(result: HostResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ').slice(0, 400);
  return text === '' ? '' : `: ${text}`;
}

const unreachable = (host: string, what: string) =>
  new SendError(
    `Could not reach ${host} over SSH while ${what}. Check that "ssh ${host} true" works without a password prompt (a key or an agent) and that its host key is known. Nothing was sent; the release here is unchanged.`,
  );

/** What the server's Cardea says about itself: the version it runs, its release folder and update mode. */
interface ServerView {
  running: string;
  source: string;
  mode: string;
}

async function serverView(shell: HostShell): Promise<ServerView | { folderMissing: string }> {
  const result = await shell.run(['sh', '-c', `"$HOME/${REMOTE_BASE}/bin/cardea" update check --json`]);
  if (result.code === SSH_CONNECT_FAILED) throw unreachable(shell.where, 'asking its Cardea for its version');
  if (result.code === 0) {
    try {
      const view = JSON.parse(result.stdout) as { running?: unknown; source?: unknown; mode?: unknown };
      if (typeof view.running === 'string' && typeof view.source === 'string') {
        return { running: view.running, source: view.source, mode: typeof view.mode === 'string' ? view.mode : 'off' };
      }
    } catch {
      // Falls through.
    }
  }
  // A release folder that does not exist yet: the first release sent there makes it.
  const missing = /the release folder (\/.+?) cannot be read/.exec(`${result.stderr}\n${result.stdout}`)?.[1];
  if (missing !== undefined) return { folderMissing: missing };
  if (result.code === 127 || /No such file/.test(result.stderr)) {
    throw new SendError(`${shell.where} has no Cardea installed by cardea where move; nothing was sent`);
  }
  throw new SendError(`cardea update check failed on ${shell.where} (exit ${result.code})${detail(result)}`);
}

/** sh run with "$1" the release folder and "$2" the id of the hidden incoming folder. */
const INCOMING = 'd="$1/.cardea-incoming-$2"';

export interface SendDeps {
  shell: HostShell;
  /** The release folder here. */
  from: string;
  /** This checkout's trusted release keys. */
  keys: readonly KeyObject[];
  /** The id of the hidden incoming folder; random by default. */
  id?: string;
}

/** Sends the newest signed release of `from` to the release folder of the server `shell` reaches. */
export async function sendRelease(deps: SendDeps): Promise<SendResult> {
  const { shell } = deps;
  const host = shell.where;
  const release = localRelease(deps.from, deps.keys);
  const { version } = release;
  const files = releaseFiles(version);
  const refused = (reason: string, folder?: string): SendResult => ({
    outcome: 'refused',
    host,
    version,
    ...(folder === undefined ? {} : { folder }),
    reason,
    lines: [`Not sent: ${reason}. The release folder on ${host} is unchanged.`],
  });

  const view = await serverView(shell);
  let folder: string;
  let running: string | undefined;
  let mode = 'off';
  if ('folderMissing' in view) {
    folder = view.folderMissing;
  } else {
    const spec = (() => {
      try {
        return parseSource(view.source);
      } catch {
        return undefined;
      }
    })();
    if (spec?.kind !== 'folder') {
      return refused(
        `${host} takes its releases from ${view.source}, not from a folder: on ${host}, run cardea update source folder:<absolute path> first`,
      );
    }
    folder = spec.path;
    running = view.running;
    mode = view.mode;
  }

  if (running !== undefined && isVersion(running)) {
    const order = compareVersions(running, version);
    if (order > 0) return refused(`${host} runs Cardea ${running}, newer than ${version}`, folder);
  }

  const listing = await shell.run(['sh', '-c', 'if [ -d "$1" ]; then ls -1A -- "$1"; fi', 'cardea-send', folder]);
  if (listing.code === SSH_CONNECT_FAILED) throw unreachable(host, 'reading its release folder');
  if (listing.code !== 0)
    throw new SendError(`reading ${folder} failed on ${host} (exit ${listing.code})${detail(listing)}`);
  const names = listing.stdout.split('\n').filter((name) => name !== '');
  const newest = releaseVersions(names).at(-1);
  if (newest !== undefined && compareVersions(newest, version) > 0) {
    return refused(`${folder} on ${host} already holds release ${newest}, newer than ${version}`, folder);
  }
  if (names.includes(files.archive)) {
    const there = await shell.run(['sh', '-c', DIGEST, 'cardea-send', join(folder, files.archive)]);
    if (there.code === SSH_CONNECT_FAILED) throw unreachable(host, 'reading its release folder');
    const same = there.code === 0 && there.stdout.trim() === release.digest;
    if (same && names.includes(files.signature)) {
      const sig = await shell.run(['sh', '-c', DIGEST, 'cardea-send', join(folder, files.signature)]);
      if (sig.code === SSH_CONNECT_FAILED) throw unreachable(host, 'reading its release folder');
      if (sig.code !== 0 || sig.stdout.trim() !== createHash('sha256').update(release.signature).digest('hex')) {
        return refused(
          `${folder} on ${host} holds ${files.archive} with a different signature; remove both there first if they should be replaced`,
          folder,
        );
      }
      return {
        outcome: 'already_there',
        host,
        folder,
        version,
        lines: [`${folder} on ${host} already holds release ${version}; nothing was copied.`],
      };
    }
    return refused(
      `${folder} on ${host} holds a different ${files.archive}; remove it there first if it should be replaced`,
      folder,
    );
  }
  if (running !== undefined && running === version) {
    return {
      outcome: 'already_there',
      host,
      folder,
      version,
      lines: [`${host} already runs Cardea ${version}; nothing was copied.`],
    };
  }

  const id = deps.id ?? randomBytes(6).toString('hex');
  const run = async (what: string, body: string, args: string[] = [], input?: Uint8Array) => {
    const result = await shell.run(
      ['sh', '-c', `set -e\n${INCOMING}\n${body}`, 'cardea-send', folder, id, ...args],
      input === undefined ? { timeoutMs: 30 * 60_000 } : { input, timeoutMs: 30 * 60_000 },
    );
    if (result.code === SSH_CONNECT_FAILED) throw unreachable(host, what);
    return result;
  };
  const cleanUp = () => run('removing the unfinished copy', 'rm -rf -- "$d"').catch(() => undefined);

  try {
    const made = await run(
      'copying the release',
      'umask 077\nmkdir -p -- "$1"\nmkdir -- "$d"\ncat > "$d/$3"',
      [files.archive],
      release.archive,
    );
    if (made.code !== 0)
      throw new SendError(`copying ${files.archive} failed on ${host} (exit ${made.code})${detail(made)}`);
    const signed = await run(
      'copying the signature',
      'umask 077\n[ -d "$d" ]\ncat > "$d/$3"',
      [files.signature],
      release.signature,
    );
    if (signed.code !== 0) {
      throw new SendError(`copying ${files.signature} failed on ${host} (exit ${signed.code})${detail(signed)}`);
    }

    // On arrival: the bytes are the ones checked here, and the server's own keys accept the signature.
    const checked = await run(
      'checking the release there',
      [
        'digest() {',
        DIGEST,
        '}',
        'printf "sha256 %s\\n" "$(digest "$d/$3")"',
        'if command -v node >/dev/null 2>&1; then',
        `  node -e "$6" "$d/$3" "$d/$4" "$5" "$HOME/${REMOTE_BASE}/app/release-keys" || true`,
        'else',
        '  echo "signature unchecked: no node"',
        'fi',
      ].join('\n'),
      [files.archive, files.signature, version, VERIFY_JS],
    );
    const digest = /^sha256 ([0-9a-f]{64})$/m.exec(checked.stdout)?.[1];
    if (checked.code !== 0 || digest === undefined) {
      await cleanUp();
      return refused(`the release could not be checked on ${host}${detail(checked)}`, folder);
    }
    if (digest !== release.digest) {
      await cleanUp();
      return refused(`${files.archive} arrived damaged on ${host} (its SHA-256 differs from the file here)`, folder);
    }
    const lines: string[] = [];
    if (/^signature ok$/m.test(checked.stdout)) {
      lines.push(`The signature of ${version} checks out on ${host} against its own release keys.`);
    } else if (/^signature unchecked/m.test(checked.stdout)) {
      lines.push(
        `${host} has no Node on its PATH, so only the digest was checked there; it checks the signature again before installing.`,
      );
    } else {
      await cleanUp();
      const why = checked.stdout
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('sha256 '))
        .join(' ')
        .slice(0, 300);
      return refused(`${host} refused the signature of ${version} (${why || 'no answer'})`, folder);
    }

    // The signature goes in before the archive: the timer never finds an archive without one.
    const placed = await run(
      'moving the release into place',
      ['[ ! -e "$1/$3" ]', 'mv -- "$d/$4" "$1/$4"', 'mv -- "$d/$3" "$1/$3"', 'rmdir -- "$d"'].join('\n'),
      [files.archive, files.signature],
    );
    if (placed.code !== 0) {
      await cleanUp();
      return refused(
        `moving the release into ${folder} failed on ${host} (exit ${placed.code})${detail(placed)}`,
        folder,
      );
    }
    lines.unshift(`Copied Cardea ${version} into ${folder} on ${host}.`);
    lines.push(
      mode === 'auto'
        ? `${host} installs it at its next hourly check, when no call is live and no meeting is near.`
        : `${host} has update.mode ${mode}: install it with cardea update apply --host ${host}, or turn on cardea update mode auto there.`,
    );
    return { outcome: 'sent', host, folder, version, lines };
  } catch (error) {
    await cleanUp();
    throw error;
  }
}
