#!/usr/bin/env node
// windows-bundle (PANT-3726): makes the Windows bundle of one signed release, the zip that Cardea-Setup.exe
// (PANT-3729) unpacks into the person's own folder. Ticket 7 of docs/research/windows-install.md, section 3.
//
//   node scripts/windows-bundle.mjs <version> --from <folder> --key <private-key.pem> [--out <folder>]
//                                   [--node <node-zip>] [--keys <folder>]
//   node scripts/windows-bundle.mjs --check <cardea-<version>-win-x64.zip> [--keys <folder>]
//
// --from is the folder release-sign.mjs wrote (cardea-<version>.tar.gz and its .sig). The release is checked
// against release-keys/*.pem of this checkout (or the .pem files of --keys) first, as release-files does. Then:
//
//   1. the pinned Node for Windows x64 (packaging/windows/node.json) is taken from --node, or downloaded from
//      nodejs.org, and refused unless its SHA-256 is the pinned one;
//   2. the release is unpacked, built here (npm ci, npm run build), and its production dependencies are then
//      installed for Windows (npm ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts);
//   3. links are replaced (the workspace packages the app imports are copied in, the rest and every .bin folder
//      dropped), source maps under node_modules are dropped, and onnxruntime keeps only win32/x64;
//   4. the folder Cardea/ (node/, app/, cardea.cmd, bundle.json) is zipped and the zip is checked as --check does;
//   5. the zip is signed with the release key over "cardea windows bundle <version> win32-x64 sha256:<hex>\n",
//      a message of its own, so the bundle cannot pass as the release archive or the other way round.
//
// Writes <out>/cardea-<version>-win-x64.zip and its .sig (out defaults to --from) and refuses to replace them.
// --check reads a bundle without building: its signature, its file list and its size.
//
// It builds on Linux or macOS. On Windows it refuses: the build unpacks the release with tar and checks the
// bundle's Unix-built files the way this file describes, and nobody has run that on Windows. What only a Windows
// computer can prove (node.exe starts, the native modules load, cardea.cmd runs) is not checked here; the command
// says so, and docs/live-checks.yaml has it as windows-bundle-runs, not_run.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync, constants as zlibConstants } from 'node:zlib';
import { zipFolder } from './zip-folder.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** The folder at the top of the zip; the installer unpacks it as %LOCALAPPDATA%\Cardea. */
export const TOP = 'Cardea';

/**
 * The longest entry name (with `Cardea/`) the bundle may hold. MAX_PATH is 260 with the closing NUL; the folder
 * above `Cardea` is %LOCALAPPDATA% (the drive, `Users\<name>\AppData\Local`), 43 characters for a 20-character user name,
 * the longest a local account can have, plus one separator: 259 - 43 - 1 = 215.
 */
export const PATH_BUDGET = 215;

/**
 * The largest bundle accepted, in bytes. The first real build (PANT-3726, 0.1.0-dev.0) was 272 MB zipped, 625 MB
 * unpacked, 45,579 files in 50,903 entries; the zip format here holds at most 65,535 entries and 4 GiB.
 */
export const MAX_BUNDLE_BYTES = 400 * 1024 * 1024;

/** Folders of Windows x64 native modules the app loads; each must hold a Windows x64 `.node`. */
export const WINDOWS_NATIVE = [
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/',
  'node_modules/@livekit/rtc-ffi-bindings-win32-x64-msvc/',
  'node_modules/@img/sharp-win32-x64/',
];

export const bundleName = (version) => `cardea-${version}-win-x64.zip`;
export const bundleMessage = (version, digest) => `cardea windows bundle ${version} win32-x64 sha256:${digest}\n`;
const releaseMessage = (version, digest) => `cardea release ${version} sha256:${digest}\n`;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const NOT_CHECKED = [
  'node.exe was not started: that needs a Windows computer',
  'the native modules (onnxruntime, LiveKit, sharp) were not loaded: that needs a Windows computer',
  'cardea.cmd was not run: that needs a Windows computer',
];

class Refusal extends Error {}
const refuse = (message) => {
  throw new Refusal(message);
};

/** What a file is, from its first bytes: elf, mach-o, pe-x64, pe-arm64, pe-x86, pe or undefined. */
export function binaryKind(head) {
  if (head.length >= 4 && head.readUInt32BE(0) === 0x7f454c46) return 'elf';
  if (head.length >= 4) {
    const magic = head.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)) return 'mach-o';
  }
  if (head.length >= 0x40 && head[0] === 0x4d && head[1] === 0x5a) {
    const at = head.readUInt32LE(0x3c);
    if (at + 6 <= head.length && head.readUInt32BE(at) === 0x50450000) {
      const machine = head.readUInt16LE(at + 4);
      if (machine === 0x8664) return 'pe-x64';
      if (machine === 0xaa64) return 'pe-arm64';
      if (machine === 0x14c) return 'pe-x86';
    }
    return 'pe';
  }
  return undefined;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** What stops Windows from holding these entry names (folders end in `/`). */
export function windowsPathProblems(names, budget = PATH_BUDGET) {
  const problems = [];
  const seen = new Map();
  for (const name of names) {
    const path = name.endsWith('/') ? name.slice(0, -1) : name;
    for (const part of path.split('/')) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what Windows refuses
      if (/[<>:"|?*\\\u0000-\u001f]/.test(part)) problems.push(`${path}: "${part}" has a character Windows refuses`);
      else if (/[. ]$/.test(part)) problems.push(`${path}: "${part}" ends in a dot or a space`);
      if (RESERVED.test(part.split('.')[0] ?? '')) problems.push(`${path}: "${part}" is a name Windows reserves`);
    }
    if (path.length > budget) problems.push(`${path}: ${path.length} characters, more than ${budget}`);
    const key = path.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined && other !== path) problems.push(`${path} and ${other} differ only in case`);
    else seen.set(key, path);
  }
  return problems;
}

/**
 * Calls `use` with the entries of a zip file (name, size, mode, and the first bytes or the whole content on
 * demand) while the file is open, and returns what it returns. No zip64.
 */
export function readZip(file, use) {
  const fd = openSync(file, 'r');
  const size = fstatSync(fd).size;
  const read = (position, length) => {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const n = readSync(fd, buf, done, length - done, position + done);
      if (n === 0) break;
      done += n;
    }
    return buf.subarray(0, done);
  };
  try {
    const tailLength = Math.min(size, 22 + 0xffff);
    const tail = read(size - tailLength, tailLength);
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new Error(`${file} is not a zip file`);
    const count = tail.readUInt16LE(at + 10);
    const centralSize = tail.readUInt32LE(at + 12);
    const centralOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || centralOffset === 0xffffffff) throw new Error(`${file} is a zip64 file, not read here`);
    const central = read(centralOffset, centralSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (central.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: its central directory is damaged`);
      const method = central.readUInt16LE(p + 10);
      const packedSize = central.readUInt32LE(p + 20);
      const entrySize = central.readUInt32LE(p + 24);
      const nameLength = central.readUInt16LE(p + 28);
      const extraLength = central.readUInt16LE(p + 30);
      const commentLength = central.readUInt16LE(p + 32);
      const externalMode = central.readUInt32LE(p + 38) >>> 16;
      const localOffset = central.readUInt32LE(p + 42);
      const name = central.subarray(p + 46, p + 46 + nameLength).toString('utf8');
      p += 46 + nameLength + extraLength + commentLength;
      const dataAt = () => {
        const local = read(localOffset, 30);
        if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`${file}: ${name} is damaged`);
        return localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      };
      const unpack = (packed, partial) => {
        if (method === 0) return packed;
        if (method !== 8) throw new Error(`${file}: ${name} uses compression method ${method}`);
        return partial ? inflateRawSync(packed, { finishFlush: zlibConstants.Z_SYNC_FLUSH }) : inflateRawSync(packed);
      };
      entries.push({
        name,
        size: entrySize,
        mode: externalMode,
        isLink: (externalMode & 0o170000) === 0o120000,
        head: (length = 4096) => {
          if (name.endsWith('/') || entrySize === 0) return Buffer.alloc(0);
          const packed = read(dataAt(), Math.min(packedSize, method === 0 ? length : length + 16384));
          return unpack(packed, packedSize > packed.length).subarray(0, length);
        },
        data: () => {
          const out = unpack(read(dataAt(), packedSize), false);
          if (out.length !== entrySize) throw new Error(`${file}: ${name} does not unpack to its size`);
          return out;
        },
      });
    }
    return use(entries);
  } finally {
    closeSync(fd);
  }
}

/** The problems with a bundle's entries for <version>; none when it is a Windows x64 bundle of that version. */
export function bundleProblems(entries, version) {
  const problems = [];
  const byName = new Map(entries.map((e) => [e.name, e]));
  const top = `${TOP}/`;
  for (const e of entries) {
    if (!e.name.startsWith(top)) problems.push(`${e.name} is outside ${top}`);
    if (e.isLink) problems.push(`${e.name} is a link`);
  }
  problems.push(...windowsPathProblems(entries.map((e) => e.name)));

  const file = (rel) => byName.get(`${top}${rel}`);
  for (const rel of [
    'cardea.cmd',
    'bundle.json',
    'node/node.exe',
    'app/package.json',
    'app/apps/receptionist/dist/cli/main.js',
    'app/apps/operator-ui/dist/index.html',
  ]) {
    if (!file(rel)) problems.push(`${top}${rel} is missing`);
  }
  const json = (rel) => {
    try {
      return JSON.parse(file(rel)?.data().toString('utf8') ?? 'null');
    } catch {
      return undefined;
    }
  };
  const app = file('app/package.json') ? json('app/package.json') : undefined;
  if (app && app.version !== version) problems.push(`the app is version ${app.version}, not ${version}`);
  const meta = file('bundle.json') ? json('bundle.json') : undefined;
  if (meta && (meta.version !== version || meta.platform !== 'win32' || meta.arch !== 'x64')) {
    problems.push(`bundle.json is not version ${version} for win32 x64`);
  }
  const node = file('node/node.exe');
  if (node && binaryKind(node.head()) !== 'pe-x64') problems.push(`${top}node/node.exe is not a Windows x64 program`);
  if (!entries.some((e) => e.name.startsWith(`${top}app/release-keys/`) && e.name.endsWith('.pem'))) {
    problems.push(`${top}app/release-keys/ holds no key; the installed Cardea could check no update`);
  }

  for (const dir of WINDOWS_NATIVE) {
    const prefix = `${top}app/${dir}`;
    const inside = entries.filter((e) => e.name.startsWith(prefix) && e.name.endsWith('.node'));
    if (inside.length === 0) problems.push(`${prefix} holds no Windows native module`);
  }
  for (const e of entries) {
    if (e.name.endsWith('/') || e.size === 0) continue;
    if (/\/onnxruntime-node\/bin\/napi-v\d+\//.test(e.name) && !/\/napi-v\d+\/win32\/x64\//.test(e.name)) {
      problems.push(`${e.name}: onnxruntime keeps only win32/x64`);
      continue;
    }
    const kind = binaryKind(e.head(4096));
    if (kind === 'elf') problems.push(`${e.name} is a Linux binary`);
    else if (kind === 'mach-o') problems.push(`${e.name} is a macOS binary`);
    else if (kind !== undefined && kind !== 'pe-x64')
      problems.push(`${e.name} is a Windows binary but not x64 (${kind})`);
    else if (kind === undefined && /\.(node|dll|exe)$/i.test(e.name))
      problems.push(`${e.name} is not a Windows program`);
  }
  return problems;
}

/** The public keys of `dir`, as release-files reads them. */
function trustedKeys(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.pem'));
  } catch {}
  return names.flatMap((n) => {
    try {
      const key = createPublicKey(readFileSync(join(dir, n)));
      return key.asymmetricKeyType === 'ed25519' ? [key] : [];
    } catch {
      return [];
    }
  });
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function signedBy(keys, message, sigFile) {
  if (!existsSync(sigFile)) return false;
  const signature = Buffer.from(readFileSync(sigFile, 'utf8').replace(/\s+/g, ''), 'base64');
  return keys.some((key) => verify(null, Buffer.from(message, 'utf8'), key, signature));
}

/** Checks a bundle: signature, file list, size. Returns the facts printed; throws a Refusal when it fails. */
export function checkBundle(zip, keysDir) {
  const match = /^cardea-(.+)-win-x64\.zip$/.exec(basename(zip));
  const version = match?.[1];
  if (version === undefined || !VERSION.test(version)) refuse(`${zip} is not named cardea-<version>-win-x64.zip`);
  if (!existsSync(zip)) refuse(`${zip} is missing`);
  if (!existsSync(`${zip}.sig`)) refuse(`${zip}.sig is missing: a bundle comes with its signature`);
  const keys = trustedKeys(keysDir);
  if (!signedBy(keys, bundleMessage(version, sha256(zip)), `${zip}.sig`)) {
    refuse(`${basename(zip)} is not signed by a trusted key in ${keysDir}, or the zip was changed after it was signed`);
  }
  const bytes = statSync(zip).size;
  if (bytes > MAX_BUNDLE_BYTES) refuse(`${basename(zip)} is ${mb(bytes)}, more than ${mb(MAX_BUNDLE_BYTES)}`);
  let found;
  try {
    found = readZip(zip, (entries) => ({
      problems: bundleProblems(entries, version),
      files: entries.filter((e) => !e.name.endsWith('/')),
      longest: Math.max(...entries.map((e) => e.name.replace(/\/$/, '').length)),
    }));
  } catch (error) {
    refuse(error.message);
  }
  const { problems, files, longest } = found;
  if (problems.length > 0)
    refuse(`${basename(zip)} is not a Windows x64 bundle of ${version}:\n  ${problems.join('\n  ')}`);
  return { version, bytes, files: files.length, unpacked: files.reduce((n, e) => n + e.size, 0), longest };
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Dependencies named by the app's package.json files (root, apps/*, packages/*). */
function appDependencies(app) {
  const names = new Set();
  const manifests = [join(app, 'package.json')];
  for (const group of ['apps', 'packages']) {
    const dir = join(app, group);
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir)) manifests.push(join(dir, n, 'package.json'));
  }
  for (const m of manifests) {
    if (!existsSync(m)) continue;
    const pkg = JSON.parse(readFileSync(m, 'utf8'));
    for (const d of Object.keys(pkg.dependencies ?? {})) names.add(d);
  }
  return names;
}

const SOURCE_MAP = /\.(js|mjs|cjs|css|d\.ts|d\.mts|d\.cts)\.map$/;

/** Makes the installed app a tree Windows can hold; returns what it did, as counts. */
export function prepareForWindows(app) {
  const needed = appDependencies(app);
  const done = { copied: 0, dropped: 0, maps: 0, trimmed: 0 };
  const walk = (dir, inNodeModules) => {
    for (const n of readdirSync(dir)) {
      const full = join(dir, n);
      const stat = lstatSync(full);
      const underModules = inNodeModules || n === 'node_modules';
      if (stat.isSymbolicLink()) {
        if (!inNodeModules) continue; // left for the check to name
        const target = resolve(dirname(full), readlinkSync(full));
        const rel = relative(app, target);
        const scoped = basename(dir).startsWith('@') ? `${basename(dir)}/${n}` : n;
        rmSync(full);
        if (!rel.startsWith('..') && needed.has(scoped) && existsSync(join(target, 'package.json'))) {
          cpSync(target, full, { recursive: true, filter: (src) => basename(src) !== 'node_modules' });
          done.copied += 1;
        } else {
          done.dropped += 1;
        }
        continue;
      }
      if (stat.isDirectory()) {
        if (inNodeModules && n === '.bin') {
          rmSync(full, { recursive: true, force: true });
          continue;
        }
        if (inNodeModules && n === 'onnxruntime-node' && existsSync(join(full, 'bin'))) {
          for (const napi of readdirSync(join(full, 'bin'))) {
            const platforms = join(full, 'bin', napi);
            if (!lstatSync(platforms).isDirectory()) continue;
            for (const platform of readdirSync(platforms)) {
              const archs = join(platforms, platform);
              if (platform !== 'win32') {
                rmSync(archs, { recursive: true, force: true });
                done.trimmed += 1;
                continue;
              }
              for (const arch of readdirSync(archs)) {
                if (arch !== 'x64') {
                  rmSync(join(archs, arch), { recursive: true, force: true });
                  done.trimmed += 1;
                }
              }
            }
          }
        }
        walk(full, underModules);
        continue;
      }
      if (inNodeModules && SOURCE_MAP.test(n)) {
        rmSync(full);
        done.maps += 1;
      }
    }
  };
  walk(app, false);
  return done;
}

/** Unpacks the Node zip into `dest`, without its top folder. */
function unpackNode(zip, dest) {
  readZip(zip, (entries) => unpackEntries(zip, entries, dest));
}

function unpackEntries(zip, entries, dest) {
  const first = entries[0]?.name.split('/')[0];
  if (!first || !entries.every((e) => e.name.startsWith(`${first}/`))) refuse(`${zip} has no single top folder`);
  for (const e of entries) {
    const rel = e.name.slice(first.length + 1);
    if (rel === '') continue;
    if (rel.split('/').includes('..')) refuse(`${zip}: ${e.name} points outside its folder`);
    const target = join(dest, rel);
    if (e.name.endsWith('/')) mkdirSync(target, { recursive: true });
    else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, e.data());
    }
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], shell: false });
  if (result.status !== 0) refuse(`${command} ${args.join(' ')} failed in the release; nothing was written`);
}

async function build(argv, platform) {
  let version;
  let from;
  let out;
  let keyPath;
  let nodeZip;
  let keysDir = join(root, 'release-keys');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => argv[++i] ?? refuse(`${a} needs a value`);
    if (a === '--from') from = value();
    else if (a === '--out') out = value();
    else if (a === '--key') keyPath = value();
    else if (a === '--node') nodeZip = value();
    else if (a === '--keys') keysDir = value();
    else if (a.startsWith('-')) refuse(`unknown option: ${a}`);
    else if (version === undefined) version = a.replace(/^v/, '');
    else refuse(`unknown argument: ${a}`);
  }
  if (!version || !from || !keyPath)
    refuse('usage: windows-bundle.mjs <version> --from <folder> --key <private-key.pem>');
  if (!VERSION.test(version)) refuse(`${version} is not a release version (x.y.z)`);
  out ??= from;
  if (platform === 'win32') {
    refuse(
      'the Windows bundle is built on Linux or macOS, not on Windows: nobody has run this build on Windows, so it is not trusted there. Nothing was written.',
    );
  }

  const archive = join(from, `cardea-${version}.tar.gz`);
  if (!existsSync(archive)) refuse(`${archive} is missing`);
  if (!existsSync(`${archive}.sig`)) refuse(`${archive}.sig is missing: a release comes with its signature`);
  if (!signedBy(trustedKeys(keysDir), releaseMessage(version, sha256(archive)), `${archive}.sig`)) {
    refuse(`${basename(archive)} is not signed by a trusted key in ${keysDir}; nothing was written`);
  }
  const zipOut = join(out, bundleName(version));
  for (const f of [zipOut, `${zipOut}.sig`]) if (existsSync(f)) refuse(`${f} is there already; nothing was replaced`);
  const key = createPrivateKey(readFileSync(keyPath));
  if (key.asymmetricKeyType !== 'ed25519') refuse('the key is not an Ed25519 private key');

  const pinFile = process.env.CARDEA_WINDOWS_NODE_PIN || join(root, 'packaging/windows/node.json');
  if (process.env.CARDEA_WINDOWS_NODE_PIN) say(`using the Node pin of ${pinFile}, not the repository's`);
  const pin = JSON.parse(readFileSync(pinFile, 'utf8'));
  const work = mkdtempSync(join(tmpdir(), 'cardea-windows-bundle-'));
  try {
    if (nodeZip === undefined) {
      nodeZip = join(work, pin.file);
      say(`downloading ${pin.file} from nodejs.org`);
      let response;
      try {
        response = await fetch(pin.url);
      } catch {
        refuse(`could not reach ${pin.url}; give the file with --node`);
      }
      if (!response.ok) refuse(`${pin.url} answered ${response.status}; give the file with --node`);
      writeFileSync(nodeZip, Buffer.from(await response.arrayBuffer()));
    }
    if (!existsSync(nodeZip)) refuse(`${nodeZip} is missing`);
    if (sha256(nodeZip) !== pin.sha256) {
      refuse(`${basename(nodeZip)} is not ${pin.file} as pinned (sha256 ${pin.sha256}); nothing was written`);
    }

    const stage = join(work, TOP);
    const app = join(stage, 'app');
    mkdirSync(app, { recursive: true });
    execFileSync('tar', ['-xzf', archive, '-C', app]);
    const have = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;
    if (have !== version) refuse(`the release archive is version ${have}, not ${version}`);

    const npm = process.env.CARDEA_BUNDLE_NPM || 'npm';
    say('building the release (npm ci, npm run build)');
    run(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], app);
    run(npm, ['run', '-s', 'build'], app);
    say('installing its production dependencies for Windows x64');
    run(
      npm,
      [
        'ci',
        '--omit=dev',
        '--os=win32',
        '--cpu=x64',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
      ],
      app,
    );
    const done = prepareForWindows(app);
    say(
      `copied ${done.copied} workspace packages in, dropped ${done.dropped} links, ${done.maps} source maps and ${done.trimmed} onnxruntime builds for other systems`,
    );

    unpackNode(nodeZip, join(stage, 'node'));
    const cmd = readFileSync(join(root, 'packaging/windows/cardea.cmd'), 'utf8').replace(/\r?\n/g, '\r\n');
    writeFileSync(join(stage, 'cardea.cmd'), cmd);
    writeFileSync(
      join(stage, 'bundle.json'),
      `${JSON.stringify(
        { version, platform: 'win32', arch: 'x64', node: pin.version, release_sha256: sha256(archive) },
        null,
        2,
      )}\n`,
    );

    const zip = join(work, bundleName(version));
    try {
      zipFolder(work, TOP, zip);
    } catch (error) {
      refuse(`${error.message}; nothing was written`);
    }
    const signature = sign(null, Buffer.from(bundleMessage(version, sha256(zip)), 'utf8'), key);
    writeFileSync(`${zip}.sig`, `${signature.toString('base64')}\n`);
    let facts;
    try {
      facts = checkBundle(zip, keysDir);
    } catch (error) {
      if (error instanceof Refusal) refuse(`${error.message}\nNothing was written.`);
      throw error;
    }
    mkdirSync(out, { recursive: true });
    copyFileSync(zip, zipOut);
    copyFileSync(`${zip}.sig`, `${zipOut}.sig`);
    report(zipOut, facts);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function say(message) {
  process.stdout.write(`windows-bundle: ${message}\n`);
}

function report(zip, facts) {
  say(
    `${zip}: Cardea ${facts.version} for Windows x64, ${mb(facts.bytes)} (${mb(facts.unpacked)} unpacked), ${facts.files} files, longest name ${facts.longest} of ${PATH_BUDGET} characters; signed and checked.`,
  );
  for (const line of NOT_CHECKED) say(`NOT CHECKED HERE: ${line} (docs/live-checks.yaml: windows-bundle-runs).`);
}

export async function main(argv, platform = process.platform) {
  try {
    if (argv[0] === '--check') {
      const zip = argv[1] ?? refuse('usage: windows-bundle.mjs --check <zip> [--keys <folder>]');
      let keysDir = join(root, 'release-keys');
      for (let i = 2; i < argv.length; i++) {
        if (argv[i] === '--keys') keysDir = argv[++i] ?? refuse('--keys needs a folder');
        else refuse(`unknown argument: ${argv[i]}`);
      }
      report(zip, checkBundle(zip, keysDir));
      return 0;
    }
    if (argv[0] === '-h' || argv[0] === '--help') {
      const text = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
      const end = text.findIndex((l) => !l.startsWith('//') && !l.startsWith('#!'));
      process.stdout.write(
        `${text
          .slice(1, end)
          .map((l) => l.replace(/^\/\/ ?/, ''))
          .join('\n')}\n`,
      );
      return 0;
    }
    await build(argv, platform);
    return 0;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stderr.write(`windows-bundle: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
