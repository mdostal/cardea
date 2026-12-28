import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// These tests install the packed tarballs with npm, which fetches every dependency it does not have
// cached. The limit is an install's time on a busy machine, not a measure of Cardea (PANT-2998).
// Only a guard against a hang: on a builder held to 6 CPUs these installs took up to 10.5 minutes.
const INSTALL_LIMIT_MS = 1_200_000;

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const dryRunScript = join(repoRoot, 'scripts/release-dry-run');
const scanScript = join(repoRoot, 'scripts/scan.mjs');
/** The version every package carries: the root package.json's, never a literal (PANT-2782). */
const rootVersion = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;

const FORBIDDEN_COMMANDS = ['npm publish', 'gh release', 'git push', 'git tag', 'gh workflow', 'git commit'] as const;

function findForbiddenCommands(text: string): string[] {
  return FORBIDDEN_COMMANDS.filter((cmd) => text.includes(cmd));
}

function isAllowedEntry(rel: string, allowWeb: boolean): boolean {
  if (rel === 'package.json' || rel === 'LICENSE' || rel === 'README.md') return true;
  if (rel.startsWith('dist/') && !rel.endsWith('.tsbuildinfo')) return true;
  if (allowWeb && rel.startsWith('web/')) return true;
  return false;
}

const tempDirs: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `cardea-pack-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('packaging and release dry run', () => {
  it('tarball contents equal the allowlist', () => {
    const raw = execFileSync(
      'npm',
      ['pack', '--dry-run', '--json', '-w', '@cardea/conversation', '-w', '@cardea/receptionist'],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const reports = JSON.parse(raw) as Array<{ name: string; files: Array<{ path: string }> }>;
    expect(reports.map((r) => r.name).sort()).toEqual(['@cardea/conversation', '@cardea/receptionist']);

    for (const report of reports) {
      const allowWeb = report.name === '@cardea/receptionist';
      const paths = report.files.map((f) => f.path);
      expect(paths).toContain('package.json');
      expect(paths).toContain('LICENSE');
      expect(paths).toContain('README.md');
      expect(paths.some((p) => p.startsWith('dist/'))).toBe(true);

      for (const p of paths) {
        expect(isAllowedEntry(p, allowWeb), `unexpected file in ${report.name}: ${p}`).toBe(true);
        expect(p).not.toMatch(/(^|\/)(\.pHive(\/|$)|test(\/|$)|scripts(\/|$)|\.env)/);
      }
    }
  });

  it('every package carries the root version before and after the release bump', () => {
    const manifests = [
      'package.json',
      'packages/conversation/package.json',
      'apps/receptionist/package.json',
      'apps/operator-ui/package.json',
    ];
    for (const rel of manifests) {
      const pkg = JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')) as {
        version: string;
        dependencies?: Record<string, string>;
      };
      expect(pkg.version, `${rel} version`).toBe(rootVersion);
      expect(pkg.version).toMatch(/^\d+\.\d+\.\d+(-dev\.\d+)?$/);
      if (rel === 'apps/receptionist/package.json') {
        expect(pkg.dependencies?.['@cardea/conversation']).toBe(rootVersion);
      }
    }
  });

  it(
    'both tarballs install into an empty directory and cardea version runs',
    () => {
      const packDir = scratch('pack');
      const installDir = scratch('install');

      execFileSync('npm', ['pack', '-w', '@cardea/conversation', '--pack-destination', packDir], {
        cwd: repoRoot,
        stdio: 'ignore',
      });
      execFileSync('npm', ['pack', '-w', '@cardea/receptionist', '--pack-destination', packDir], {
        cwd: repoRoot,
        stdio: 'ignore',
      });

      const tarballs = readdirSync(packDir)
        .filter((f) => f.endsWith('.tgz'))
        .map((f) => join(packDir, f));
      expect(tarballs).toHaveLength(2);

      execFileSync('npm', ['init', '-y'], { cwd: installDir, stdio: 'ignore' });
      execFileSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund', '--ignore-scripts', ...tarballs], {
        cwd: installDir,
        stdio: 'ignore',
      });

      const out = execFileSync(join(installDir, 'node_modules/.bin/cardea'), ['version'], {
        cwd: installDir,
        encoding: 'utf8',
      });
      expect(out.trim()).toBe(rootVersion);
    },
    INSTALL_LIMIT_MS,
  );

  it('scan rules pass over the unpacked tarballs', () => {
    const packDir = scratch('scan-pack');
    const unpackDir = scratch('scan-unpack');

    execFileSync('npm', ['pack', '-w', '@cardea/conversation', '--pack-destination', packDir], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    execFileSync('npm', ['pack', '-w', '@cardea/receptionist', '--pack-destination', packDir], {
      cwd: repoRoot,
      stdio: 'ignore',
    });

    for (const file of readdirSync(packDir).filter((f) => f.endsWith('.tgz'))) {
      const target = join(unpackDir, file.replace(/\.tgz$/, ''));
      mkdirSync(target, { recursive: true });
      execFileSync('tar', ['-xzf', join(packDir, file), '-C', target]);

      const result = spawnSync(process.execPath, [scanScript, '--root', target], {
        cwd: tmpdir(),
        encoding: 'utf8',
        env: { ...process.env, CARDEA_SCAN_DENYLIST: '' },
      });
      expect(result.stdout, `scan hits in ${file}`).toBe('');
      expect(result.stderr, `scan stderr in ${file}`).toBe('');
      expect(result.status).toBe(0);
    }
  });

  it('release-dry-run contains no publish, push or tag command', () => {
    const text = readFileSync(dryRunScript, 'utf8');
    expect(findForbiddenCommands(text)).toEqual([]);
  });

  it('fails on each planted command', () => {
    const baseText = readFileSync(dryRunScript, 'utf8');
    const dir = scratch('planted');
    for (const cmd of FORBIDDEN_COMMANDS) {
      const copyPath = join(dir, `copy-${cmd.replace(/\s+/g, '-')}`);
      writeFileSync(copyPath, `${baseText}\n# planted: ${cmd}\n`);
      const text = readFileSync(copyPath, 'utf8');
      expect(findForbiddenCommands(text)).toContain(cmd);
    }
  });

  it(
    'release-dry-run packs, installs, runs cardea version, setup and a talk, then the release gate, creating no tag',
    () => {
      const tagsBefore = execFileSync('git', ['tag'], { cwd: repoRoot, encoding: 'utf8' });
      const result = spawnSync('bash', [dryRunScript], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      const tagsAfter = execFileSync('git', ['tag'], { cwd: repoRoot, encoding: 'utf8' });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`cardea version: ${rootVersion}`);
      // Setup from the example answers and one scripted conversation run from the installed program.
      expect(result.stdout).toContain('== cardea setup --answers answers.example.yaml ==');
      expect(result.stdout).toContain('== cardea talk example-studio --script fit-forward.convo.yaml ==');
      expect(result.stdout).toMatch(/would forward to/);
      expect(result.stdout).toContain('== release gate ==');
      expect(result.stdout).toContain(`release-dry-run: ok (${rootVersion})`);
      expect(tagsAfter).toBe(tagsBefore);
    },
    INSTALL_LIMIT_MS,
  );

  it('release-dry-run fails on an unexpected file', () => {
    const packDir = scratch('extra-pack');
    const unpackDir = scratch('extra-unpack');

    execFileSync('npm', ['pack', '-w', '@cardea/conversation', '--pack-destination', packDir], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    execFileSync('npm', ['pack', '-w', '@cardea/receptionist', '--pack-destination', packDir], {
      cwd: repoRoot,
      stdio: 'ignore',
    });

    const convTgz = readdirSync(packDir).find((f) => f.startsWith('cardea-conversation-') && f.endsWith('.tgz'));
    expect(convTgz).toBeDefined();
    const convPath = join(packDir, convTgz as string);

    execFileSync('tar', ['-xzf', convPath, '-C', unpackDir]);
    writeFileSync(join(unpackDir, 'package/unexpected-secret.txt'), 'nope\n');
    execFileSync('tar', ['-czf', convPath, '-C', unpackDir, 'package']);

    const result = spawnSync('bash', [dryRunScript, '--tarball-dir', packDir], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('unexpected-secret.txt');
  });
});
