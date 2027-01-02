#!/usr/bin/env node
// release-sign (PANT-3318): makes the two files `cardea update` installs from one release tag.
//
//   cardea-<version>.tar.gz      the files of the tag and the program compiled from them here (prebuilt.json,
//                                scripts/prebuilt.mjs), so that nobody's device has to compile. No folder prefix:
//                                the files sit at the root, as `cardea update apply` unpacks them into app.new.
//                                It needs npm and some minutes; --sources-only leaves the compiled program out.
//   cardea-<version>.tar.gz.sig  base64 Ed25519 signature over
//                                "cardea release <version> sha256:<hex of the archive>\n".
//
// Upload both as assets of the GitHub release of the tag (or copy them into a folder: source). The
// private key never enters the repository; its public half goes in release-keys/<name>.pem.
//
// --send <host> (PANT-3687, repeatable) then runs `cardea update send <host> --from <dir> --yes` for a
// server whose update source is a folder: the files are copied there over SSH and checked on arrival,
// and the server's own hourly check installs them. It needs a built CLI (npm run build). A server that
// cannot be reached is named and the script exits 1; the files written here stay as they are.
//
//   node scripts/release-sign.mjs <tag> --key <private-key.pem> [--out <dir>] [--sources-only] [--send <host>]...
//   node scripts/release-sign.mjs --new-key <private-key.pem> <public-key.pem>   # makes a key pair
//
// The tag is vX.Y.Z and its version must match the root package.json at that tag.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { writePrebuilt } from './prebuilt.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** The GNU tar a release is packed with (its --sort and --owner make the archive the same each time): `gtar` where
 *  the system tar is another one, as on a Mac with GNU tar from Homebrew. test/scripts/prebuilt.test.ts looks the same
 *  way. */
function gnuTar() {
  for (const name of ['gtar', 'tar']) {
    const run = spawnSync(name, ['--version'], { encoding: 'utf8' });
    if (run.status === 0 && run.stdout.includes('GNU tar')) return name;
  }
  return undefined;
}

function fail(message) {
  process.stderr.write(`release-sign: ${message}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args[0] === '--new-key') {
  const [, privatePath, publicPath] = args;
  if (!privatePath || !publicPath) fail('usage: --new-key <private-key.pem> <public-key.pem>');
  const pair = generateKeyPairSync('ed25519');
  writeFileSync(privatePath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  writeFileSync(publicPath, pair.publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  process.stdout.write(`Wrote ${privatePath} (keep it out of the repository) and ${publicPath}.\n`);
  process.exit(0);
}

let tag;
let keyPath;
let out = '.';
let compiled = true;
const sends = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--key') keyPath = args[++i];
  else if (args[i] === '--out') out = args[++i];
  else if (args[i] === '--sources-only') compiled = false;
  else if (args[i] === '--send') sends.push(args[++i] ?? fail('--send needs a host'));
  else if (tag === undefined) tag = args[i];
  else fail(`unknown argument: ${args[i]}`);
}
if (!tag || !keyPath) fail('usage: <tag> --key <private-key.pem> [--out <dir>] [--send <host>]...');
const cli = join(root, 'apps/receptionist/dist/cli/main.js');
if (sends.length > 0 && !existsSync(cli)) fail(`--send needs the built CLI at ${cli}; run npm run build first`);
const version = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1];
if (version === undefined) fail(`${tag} is not a release tag (vX.Y.Z)`);

const git = (...argv) => execFileSync('git', ['-C', root, ...argv], { maxBuffer: 1 << 30 });
const pkg = JSON.parse(git('show', `${tag}:package.json`).toString('utf8'));
if (pkg.version !== version) fail(`package.json at ${tag} says ${pkg.version}, not ${version}`);

// The archive check (D262): the six gate rules over exactly the source files of this tag, with no allow
// list. A tag with a hit is not signed. It reads the source; the compiled program packed below is not read.
try {
  execFileSync(process.execPath, [join(root, 'scripts/security-lint.mjs'), '--archive', tag], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
} catch {
  fail(`the archive of ${tag} matches a gate rule (see above); it was not signed`);
}

const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'ed25519') fail('the key is not an Ed25519 private key');

mkdirSync(out, { recursive: true });
const name = `cardea-${version}.tar.gz`;
if (compiled) {
  const tar = gnuTar() ?? fail('packing the compiled program needs GNU tar (on a Mac: brew install gnu-tar)');
  const work = mkdtempSync(join(tmpdir(), 'cardea-release-'));
  try {
    execFileSync('tar', ['-x', '-C', work], { input: git('archive', '--format=tar', tag), maxBuffer: 1 << 30 });
    const npm = (...argv) => execFileSync('npm', argv, { cwd: work, stdio: ['ignore', 'inherit', 'inherit'] });
    process.stdout.write(`Compiling ${tag}.\n`);
    npm('ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error');
    npm('run', '-s', 'compile');
    // What only a developer reads, and what would tell the compiler that there is nothing to do.
    for (const file of readdirSync(work, { recursive: true, encoding: 'utf8' }))
      if (/^(?:apps|packages)\/[^/]+\/dist\/.*(?:\.map|\.d\.ts|\.tsbuildinfo)$/.test(file)) rmSync(join(work, file));
    rmSync(join(work, 'apps/operator-ui/build'), { recursive: true, force: true });
    writePrebuilt(work, version);
    const day = git('log', '-1', '--format=%ct', tag).toString('utf8').trim();
    const plain = execFileSync(
      tar,
      [
        '--sort=name',
        `--mtime=@${day}`,
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        // Fetched again by each device for its own processor; and the face the website shows.
        ...['node_modules', 'dist-site-face'].map((name) => `--exclude=${name}`),
        '-c',
        '-C',
        work,
        '--',
        ...readdirSync(work).sort(),
      ],
      { maxBuffer: 1 << 30 },
    );
    writeFileSync(join(out, name), gzipSync(plain, { level: 9 }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
} else {
  git('archive', '--format=tar.gz', '-o', resolve(out, name), tag);
}
const archive = readFileSync(join(out, name));
const digest = createHash('sha256').update(archive).digest('hex');
const signature = sign(null, Buffer.from(`cardea release ${version} sha256:${digest}\n`, 'utf8'), key);

writeFileSync(join(out, `${name}.sig`), `${signature.toString('base64')}\n`);
process.stdout.write(`Wrote ${join(out, name)} and ${join(out, `${name}.sig`)} (sha256 ${digest}).\n`);

let unsent = 0;
for (const host of sends) {
  process.stdout.write(`Sending release ${version} to ${host}.\n`);
  try {
    execFileSync(process.execPath, [cli, 'update', 'send', host, '--from', resolve(out), '--yes'], {
      stdio: 'inherit',
    });
  } catch {
    unsent += 1;
  }
}
if (unsent > 0) {
  process.stderr.write(
    `release-sign: ${unsent} of ${sends.length} servers did not take release ${version}; the files here are unchanged.\n`,
  );
  process.exit(1);
}
