// scripts/copy-assets.mjs copies a package's .sql files from src/ into dist/ (run by `npm run build`),
// and removes a .sql copy in dist/ whose source is gone.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/copy-assets.mjs', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('copy-assets', () => {
  it('copies .sql files into dist at the same relative path', () => {
    const pkg = mkdtempSync(join(tmpdir(), 'cardea-assets-'));
    scratch.push(pkg);
    mkdirSync(join(pkg, 'src', 'store', 'migrations', 'x'), { recursive: true });
    writeFileSync(join(pkg, 'src', 'store', 'migrations', 'x', '0001_a.sql'), 'select 1;\n');
    writeFileSync(join(pkg, 'src', 'index.ts'), 'export {};\n');
    execFileSync(process.execPath, [script, pkg], { encoding: 'utf8' });
    expect(readFileSync(join(pkg, 'dist', 'store', 'migrations', 'x', '0001_a.sql'), 'utf8')).toBe('select 1;\n');
    expect(existsSync(join(pkg, 'dist', 'index.ts'))).toBe(false);
  });

  it('removes a .sql copy whose source was renamed, and leaves other dist files alone (PANT-3076)', () => {
    const pkg = mkdtempSync(join(tmpdir(), 'cardea-assets-'));
    scratch.push(pkg);
    const src = join(pkg, 'src', 'store', 'migrations', 'x');
    const dist = join(pkg, 'dist', 'store', 'migrations', 'x');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, '0036_a.sql'), 'create table a (id integer);\n');
    execFileSync(process.execPath, [script, pkg], { encoding: 'utf8' });
    expect(existsSync(join(dist, '0036_a.sql'))).toBe(true);
    writeFileSync(join(pkg, 'dist', 'index.js'), 'export {};\n');
    writeFileSync(join(pkg, 'dist', 'logo.png'), 'png');

    renameSync(join(src, '0036_a.sql'), join(src, '0038_a.sql'));
    const out = execFileSync(process.execPath, [script, pkg], { encoding: 'utf8' });
    expect(readdirSync(dist)).toEqual(['0038_a.sql']);
    expect(out).toMatch(/1 stale file\(s\) removed/);
    expect(existsSync(join(pkg, 'dist', 'index.js'))).toBe(true);
    expect(existsSync(join(pkg, 'dist', 'logo.png'))).toBe(true);
  });

  it('ships the scan rule table beside the lesson checker (s23-lesson-format, S23.8)', () => {
    // The build wrote it. Running it again here rewrites files that other tests read at the same moment: a
    // full check once found an empty sound file while it packed the release. Only a tree never built runs it.
    if (!existsSync(join(root, 'apps', 'receptionist', 'dist', 'share', 'scan-rules.mjs'))) {
      execFileSync(process.execPath, [script, join(root, 'apps', 'receptionist')], { encoding: 'utf8' });
    }
    for (const name of ['scan-rules.mjs', 'scrub-host-paths.mjs']) {
      expect(readFileSync(join(root, 'apps', 'receptionist', 'dist', 'share', name), 'utf8')).toBe(
        readFileSync(join(root, 'scripts', name), 'utf8'),
      );
    }
  });

  it('both build scripts run it', () => {
    const build = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')).scripts.build as string;
    // The root's `build` compiles through `compile`, unless a release brought its program (scripts/build.mjs).
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.compile).toMatch(/copy-assets\.mjs/);
    expect(build('apps/receptionist/package.json')).toMatch(/copy-assets\.mjs/);
  });
});
