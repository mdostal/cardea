#!/usr/bin/env node
// container-release (PANT-5039): the container image of one release tag, for amd64 and arm64, built from
// the Dockerfile over exactly the files of the tag.
//
// Without --push nothing leaves this machine: both processors are built into
// cardea-image-<version>.oci.tar (an OCI image layout), and the image for this machine's processor is
// loaded and must print the tag's version from `cardea version`. This is the rehearsal.
//
// With --push the image goes to <IMAGE>:<version> (scripts/container-image.mjs names IMAGE; also
// `:latest` with --latest). The registry's copy is pulled back by digest and must print the version too.
// Publishing is the owner's step: run --push only once the owner has approved the registry name.
//
// Both write cardea-image-<version>.txt, one line naming the image by digest:
//   cardea image <version> <IMAGE>@sha256:<hex>
// and with --key cardea-image-<version>.txt.sig, the base64 Ed25519 signature over that line made with the
// release key (the public half is in release-keys/, as for the program archive, scripts/release-sign.mjs).
// Attach both to the GitHub release with compose.yaml. The README's "Container" section shows the check.
//
//   node scripts/container-release.mjs <tag> [--push] [--latest] [--key <private-key.pem>] [--out <dir>]
//
// The tag is vX.Y.Z and its version must match the root package.json at that tag. The archive check runs
// over the tag first (scripts/security-lint.mjs --archive), as for the program archive. Needs Docker with
// buildx and a builder that builds both processors (see fail hints below).

import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE, PLATFORMS } from './container-image.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** The version of a release tag (`v0.1.3` → `0.1.3`), or undefined for anything else. */
export function tagVersion(tag) {
  return /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1];
}

/** The line the release key signs, naming the image of a version by digest. */
export function imageLine(version, digest) {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error(`${digest} is not a sha256 digest`);
  return `cardea image ${version} ${IMAGE}@${digest}\n`;
}

/** The OCI labels of the image: the version is the release version. */
export function labels({ version, revision, created, source }) {
  return {
    'org.opencontainers.image.title': 'cardea',
    'org.opencontainers.image.version': version,
    'org.opencontainers.image.revision': revision,
    'org.opencontainers.image.created': created,
    'org.opencontainers.image.licenses': 'MIT',
    ...(source === undefined ? {} : { 'org.opencontainers.image.source': source }),
  };
}

/**
 * The `docker buildx build` arguments for one release. `push` sends the image to the registry; otherwise
 * `out` receives an OCI layout tar. Either way the metadata file reports the digest.
 */
export function buildArgs({ version, context, metadataFile, push, latest = false, out, labelSet }) {
  const tags = push ? [`${IMAGE}:${version}`, ...(latest ? [`${IMAGE}:latest`] : [])] : [];
  const output = push ? ['--push'] : ['--output', `type=oci,dest=${join(out, `cardea-image-${version}.oci.tar`)}`];
  return [
    'buildx',
    'build',
    '--platform',
    PLATFORMS.join(','),
    ...tags.flatMap((tag) => ['--tag', tag]),
    ...Object.entries(labelSet).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
    '--metadata-file',
    metadataFile,
    ...output,
    context,
  ];
}

function fail(message) {
  process.stderr.write(`container-release: ${message}\n`);
  process.exit(2);
}

function main(args) {
  let tag;
  let keyPath;
  let out = '.';
  let push = false;
  let latest = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--key') keyPath = args[++i];
    else if (args[i] === '--out') out = args[++i];
    else if (args[i] === '--push') push = true;
    else if (args[i] === '--latest') latest = true;
    else if (tag === undefined) tag = args[i];
    else fail(`unknown argument: ${args[i]}`);
  }
  if (!tag) fail('usage: <tag> [--push] [--latest] [--key <private-key.pem>] [--out <dir>]');
  if (latest && !push) fail('--latest only applies with --push');
  const version = tagVersion(tag);
  if (version === undefined) fail(`${tag} is not a release tag (vX.Y.Z)`);

  const git = (...argv) => execFileSync('git', ['-C', root, ...argv], { maxBuffer: 1 << 30 });
  const pkg = JSON.parse(git('show', `${tag}:package.json`).toString('utf8'));
  if (pkg.version !== version) fail(`package.json at ${tag} says ${pkg.version}, not ${version}`);
  const key = keyPath === undefined ? undefined : createPrivateKey(readFileSync(keyPath));
  if (key !== undefined && key.asymmetricKeyType !== 'ed25519') fail('the key is not an Ed25519 private key');

  const docker = (...argv) => execFileSync('docker', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const builder = (() => {
    try {
      return docker('buildx', 'inspect', '--bootstrap');
    } catch {
      return fail('docker buildx does not answer; install Docker with the buildx plug-in');
    }
  })();
  const missing = PLATFORMS.filter((platform) => !builder.includes(platform));
  if (missing.length > 0 || /^Driver:\s+docker\s*$/m.test(builder)) {
    fail(
      `the current buildx builder cannot build ${PLATFORMS.join(' and ')} into one image (missing: ${missing.join(', ') || 'none'}). ` +
        'Make one with `docker buildx create --name cardea-release --driver docker-container --use`; for the other ' +
        'processor it needs emulation, `docker run --privileged --rm tonistiigi/binfmt --install amd64,arm64`.',
    );
  }

  // The archive check (D262), as for the program archive: a tag with a hit is not built.
  try {
    execFileSync(process.execPath, [join(root, 'scripts/security-lint.mjs'), '--archive', tag], {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  } catch {
    fail(`the archive of ${tag} matches a gate rule (see above); no image was built`);
  }

  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'cardea-container-release-'));
  try {
    const context = join(work, 'context');
    mkdirSync(context);
    execFileSync('tar', ['-x', '-C', context], { input: git('archive', '--format=tar', tag), maxBuffer: 1 << 30 });
    const revision = git('rev-list', '-n', '1', tag).toString('utf8').trim();
    const epoch = git('log', '-1', '--format=%ct', tag).toString('utf8').trim();
    const source = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const labelSet = labels({ version, revision, created: new Date(Number(epoch) * 1000).toISOString(), source });
    const metadataFile = join(work, 'metadata.json');
    const argv = buildArgs({ version, context, metadataFile, push, latest, out: resolve(out), labelSet });
    process.stdout.write(`Building ${tag} for ${PLATFORMS.join(' and ')}${push ? ` and pushing ${IMAGE}` : ''}.\n`);
    execFileSync('docker', argv, { stdio: 'inherit', env: { ...process.env, SOURCE_DATE_EPOCH: epoch } });
    const digest = JSON.parse(readFileSync(metadataFile, 'utf8'))['containerimage.digest'];
    const line = imageLine(version, digest);

    // The image must say it is this release: the registry's copy when pushed, else this processor's build.
    let checked;
    if (push) {
      checked = `${IMAGE}@${digest}`;
      const index = docker('buildx', 'imagetools', 'inspect', checked, '--raw');
      const platforms = (JSON.parse(index).manifests ?? [])
        .map(({ platform }) => (platform ? `${platform.os}/${platform.architecture}` : ''))
        .filter((platform) => PLATFORMS.includes(platform));
      for (const platform of PLATFORMS) if (!platforms.includes(platform)) fail(`${checked} has no ${platform} image`);
    } else {
      checked = `cardea-container-release:${version}`;
      execFileSync('docker', ['buildx', 'build', '--load', '--tag', checked, context], {
        stdio: ['ignore', 'ignore', 'inherit'],
        env: { ...process.env, SOURCE_DATE_EPOCH: epoch },
      });
    }
    const said = docker('run', '--rm', checked, 'version').trim();
    if (!push) execFileSync('docker', ['image', 'rm', checked], { stdio: 'ignore' });
    if (said !== version) fail(`${checked} says it is version ${said}, not ${version}`);

    const name = join(out, `cardea-image-${version}.txt`);
    writeFileSync(name, line);
    const written = [name];
    if (key !== undefined) {
      writeFileSync(`${name}.sig`, `${sign(null, Buffer.from(line, 'utf8'), key).toString('base64')}\n`);
      written.push(`${name}.sig`);
    }
    if (!push) written.unshift(join(out, `cardea-image-${version}.oci.tar`));
    process.stdout.write(`${line}Wrote ${written.join(', ')}.${push ? '' : ' Nothing was pushed.'}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
