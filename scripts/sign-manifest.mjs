// Run after release-files. The previous manifest and surface come from the trusted release archive.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, notes, key, report] = process.argv.slice(2);
if (!report || !process.env.CARDEA_PREVIOUS_RELEASE)
  throw new Error('Expected output directory, notes JSON, mounted key, verify report and CARDEA_PREVIOUS_RELEASE');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const { version } = json('package.json');
const commit = git('rev-parse', 'HEAD');
if (
  git('status', '--porcelain') ||
  git('rev-parse', 'origin/main') !== commit ||
  git('rev-parse', `v${version}^{commit}`) !== commit
)
  throw new Error('Build from a clean tagged main checkout');
if (
  !readFileSync(report, 'utf8')
    .split('\n')
    .some((line) => line.startsWith(`VERIFY OK ${commit.slice(0, 12)} `))
)
  throw new Error('Missing successful scripts/verify report for this commit');
const pub = createPublicKey(readFileSync(json('update.config.json').key));
const archive = `cardea-${version}.tar.gz`;
const windows = `cardea-${version}-win-x64.zip`;
const allowed = new Set([
  archive,
  `${archive}.sig`,
  windows,
  `${windows}.sig`,
  'install',
  'install-server',
  'SHA256SUMS',
  `Install-Cardea-${version}.zip`,
]);
const files = readdirSync(out)
  .sort()
  .map((name) => {
    if (!allowed.has(name)) throw new Error('Unexpected file in release output');
    const bytes = readFileSync(join(out, name));
    return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
const digest = files.find((file) => file.name === archive)?.sha256;
if (
  !digest ||
  !verify(
    null,
    Buffer.from(`cardea release ${version} sha256:${digest}\n`),
    pub,
    Buffer.from(readFileSync(join(out, `${archive}.sig`), 'utf8'), 'base64'),
  )
)
  throw new Error('Untrusted archive');
const previous = json(process.env.CARDEA_PREVIOUS_RELEASE);
const { kind, summary, changes, breaks, min_from, data_reversible } = json(notes);
const manifest = {
  schema: 'pantheon.release/v1',
  product: 'mdostal/cardea',
  version,
  commit,
  kind,
  summary,
  changes,
  breaks,
  min_from,
  data_reversible,
  breaking_versions: [...previous.breaking_versions, ...(kind === 'breaking' ? [version] : [])],
  checks: { gate: 'passed', steps: ['verify'] },
  files,
};
const file = join(out, 'release.json');
const encode = () => Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(file, encode(), { flag: 'wx' });
execFileSync('scripts/release-guard', [file], { stdio: 'inherit' });
manifest.checks.steps.push('release-guard');
const bytes = encode();
const signature = sign(null, bytes, readFileSync(key));
if (!verify(null, bytes, pub, signature)) throw new Error('Signing key does not match shipped key');
writeFileSync(file, bytes);
writeFileSync(`${file}.sig`, `${signature.toString('base64')}\n`, { flag: 'wx' });
