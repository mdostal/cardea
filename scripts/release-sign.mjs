#!/usr/bin/env node
// release-sign (PANT-3318): makes the two files `cardea update` installs from one release tag.
//
//   cardea-<version>.tar.gz      `git archive` of the tag, with no folder prefix: the files sit at the
//                                root of the archive, as `cardea update apply` unpacks them into app.new.
//   cardea-<version>.tar.gz.sig  base64 Ed25519 signature over
//                                "cardea release <version> sha256:<hex of the archive>\n".
//
// Upload both as assets of the GitHub release of the tag (or copy them into a folder: source). The
// private key never enters the repository; its public half goes in release-keys/<name>.pem.
//
//   node scripts/release-sign.mjs <tag> --key <private-key.pem> [--out <dir>]
//   node scripts/release-sign.mjs --new-key <private-key.pem> <public-key.pem>   # makes a key pair
//
// The tag is vX.Y.Z and its version must match the root package.json at that tag.

import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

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
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--key') keyPath = args[++i];
  else if (args[i] === '--out') out = args[++i];
  else if (tag === undefined) tag = args[i];
  else fail(`unknown argument: ${args[i]}`);
}
if (!tag || !keyPath) fail('usage: <tag> --key <private-key.pem> [--out <dir>]');
const version = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1];
if (version === undefined) fail(`${tag} is not a release tag (vX.Y.Z)`);

const git = (...argv) => execFileSync('git', ['-C', root, ...argv]);
const pkg = JSON.parse(git('show', `${tag}:package.json`).toString('utf8'));
if (pkg.version !== version) fail(`package.json at ${tag} says ${pkg.version}, not ${version}`);

const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'ed25519') fail('the key is not an Ed25519 private key');

mkdirSync(out, { recursive: true });
const name = `cardea-${version}.tar.gz`;
git('archive', '--format=tar.gz', '-o', resolve(out, name), tag);
const archive = readFileSync(join(out, name));
const digest = createHash('sha256').update(archive).digest('hex');
const signature = sign(null, Buffer.from(`cardea release ${version} sha256:${digest}\n`, 'utf8'), key);

writeFileSync(join(out, `${name}.sig`), `${signature.toString('base64')}\n`);
process.stdout.write(`Wrote ${join(out, name)} and ${join(out, `${name}.sig`)} (sha256 ${digest}).\n`);
