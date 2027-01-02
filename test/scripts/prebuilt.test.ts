// A release brings its compiled program (PANT-4303): scripts/release-sign.mjs compiles it, `npm run build` finds it
// and compiles nothing, and an install fetches only what the program runs with.
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { verifyRelease } from '../../apps/receptionist/src/update/verify.js';
import { isPrebuilt, PREBUILT } from '../../scripts/prebuilt.mjs';

const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
/** A test that packs the compiled program, which needs GNU tar: skipped on a Mac without Homebrew's gnu-tar. */
const packs = it.skipIf(
  !['gtar', 'tar'].some((name) => spawnSync(name, ['--version'], { encoding: 'utf8' }).stdout?.includes('GNU tar')),
);

/** A checkout in miniature with the real build and sign scripts; compiling writes the two files a release needs. */
function checkout(more: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-prebuilt-'));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const pkg = {
    name: 'cardea-fixture',
    version: '1.2.0',
    private: true,
    scripts: { build: 'node scripts/build.mjs', compile: 'node scripts/compile.mjs' },
  };
  put('package.json', JSON.stringify(pkg));
  put(
    'package-lock.json',
    JSON.stringify({ name: pkg.name, version: '1.2.0', lockfileVersion: 3, requires: true, packages: { '': pkg } }),
  );
  put('.gitignore', 'dist/\ndist-demo/\nnode_modules/\n');
  put('apps/receptionist/package.json', JSON.stringify({ version: '1.2.0' }));
  put('apps/receptionist/src/main.js', 'one');
  put('apps/receptionist/test/main.test.js', 'a test');
  put(
    'scripts/compile.mjs',
    `import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
     for (const dir of ['apps/receptionist/dist/cli', 'apps/operator-ui/dist', 'apps/operator-ui/dist-demo']) mkdirSync(dir, { recursive: true });
     cpSync('apps/receptionist/src/main.js', 'apps/receptionist/dist/cli/main.js');
     writeFileSync('apps/receptionist/dist/cli/main.d.ts', 'types');
     writeFileSync('apps/receptionist/dist/tsconfig.tsbuildinfo', '{}');
     for (const page of ['dist', 'dist-demo']) writeFileSync('apps/operator-ui/' + page + '/index.html', '<p>page</p>');
     writeFileSync('compiled', 'yes');`,
  );
  // Signing runs the archive check first (D262); the check and its rule table are tooling a release leaves out.
  for (const file of ['build.mjs', 'prebuilt.mjs', 'release-sign.mjs', 'security-lint.mjs', 'security-rules.mjs'])
    cpSync(join(scripts, file), join(root, 'scripts', file));
  put('.gitattributes', '/scripts/security-*.mjs export-ignore\n');
  for (const [path, text] of Object.entries(more)) put(path, text);
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'one');
  git('tag', 'v1.2.0');
  const keys = generateKeyPairSync('ed25519');
  const key = join(mkdtempSync(join(tmpdir(), 'cardea-prebuilt-key-')), 'release.pem');
  writeFileSync(key, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return { root, key, publicKey: keys.publicKey };
}

function signRelease(t: ReturnType<typeof checkout>, out: string, ...more: string[]) {
  execFileSync(
    process.execPath,
    [join(t.root, 'scripts/release-sign.mjs'), 'v1.2.0', '--key', t.key, '--out', out, ...more],
    { cwd: t.root, stdio: 'pipe', env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` } },
  );
  const file = join(out, 'cardea-1.2.0.tar.gz');
  const app = mkdtempSync(join(tmpdir(), 'cardea-prebuilt-app-'));
  execFileSync('tar', ['-xzf', file, '-C', app]);
  return { app, archive: readFileSync(file), signature: readFileSync(`${file}.sig`) };
}

const build = (app: string) =>
  spawnSync('npm', ['run', '-s', 'build'], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
  });

packs('the signed release holds the compiled program, and building it compiles nothing', () => {
  const t = checkout();
  const { app, archive, signature } = signRelease(t, join(t.root, 'out'));
  expect(verifyRelease({ version: '1.2.0', archive, signature }, [t.publicKey])).toMatchObject({ ok: true });
  expect(existsSync(join(app, 'apps/receptionist/dist/cli/main.js'))).toBe(true);
  // Left out: types, and the note that would make the compiler believe its work is done.
  expect(existsSync(join(app, 'apps/receptionist/dist/cli/main.d.ts'))).toBe(false);
  expect(existsSync(join(app, 'apps/receptionist/dist/tsconfig.tsbuildinfo'))).toBe(false);
  expect(existsSync(join(app, 'node_modules'))).toBe(false);
  expect(isPrebuilt(app)).toBe(true);

  rmSync(join(app, 'compiled'));
  const done = build(app);
  expect(done.stdout).toContain('This release is compiled already.');
  expect(done.status).toBe(0);
  expect(existsSync(join(app, 'compiled'))).toBe(false);

  // The same tag gives the same archive.
  expect(signRelease(t, join(t.root, 'again')).archive.equals(archive)).toBe(true);
});

it('signs no tag whose archive holds a line a gate rule matches (PANT-4975)', () => {
  // A host that takes anything from anyone, in a file the release would hold.
  const t = checkout({ 'apps/receptionist/src/notes.js': '// posts to https://webhook.site/example\n' });
  const out = join(t.root, 'out');
  let said = '';
  try {
    signRelease(t, out);
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: Buffer; stderr?: Buffer };
    said = `${stdout}${stderr}`;
  }
  expect(said).toContain('apps/receptionist/src/notes.js:1 gate-drop-service');
  expect(said).toContain('it was not signed');
  expect(existsSync(join(out, 'cardea-1.2.0.tar.gz'))).toBe(false);
  expect(existsSync(join(out, 'cardea-1.2.0.tar.gz.sig'))).toBe(false);
});

packs('compiles as before when a source changed, when a compiled file is missing, and in a checkout', () => {
  const t = checkout();
  const { app } = signRelease(t, join(t.root, 'out'));
  const main = join(app, 'apps/receptionist/dist/cli/main.js');
  // A test is not part of the program.
  writeFileSync(join(app, 'apps/receptionist/test/main.test.js'), 'another test');
  expect(isPrebuilt(app)).toBe(true);
  writeFileSync(join(app, 'apps/receptionist/src/main.js'), 'two');
  expect(build(app).status).toBe(0);
  expect(readFileSync(main, 'utf8')).toBe('two');

  writeFileSync(join(app, 'apps/receptionist/src/main.js'), 'one');
  expect(isPrebuilt(app)).toBe(true);
  rmSync(main);
  expect(build(app).status).toBe(0);
  expect(existsSync(main)).toBe(true);

  expect(existsSync(join(t.root, PREBUILT))).toBe(false);
  expect(build(t.root).status).toBe(0);
  expect(existsSync(join(t.root, 'compiled'))).toBe(true);
});

it('--sources-only leaves the compiled program out', () => {
  const t = checkout();
  const { app } = signRelease(t, join(t.root, 'out'), '--sources-only');
  expect(existsSync(join(app, PREBUILT))).toBe(false);
  expect(existsSync(join(app, 'apps/receptionist/dist'))).toBe(false);
  expect(existsSync(join(app, 'apps/receptionist/src/main.js'))).toBe(true);
});
