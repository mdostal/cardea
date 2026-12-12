// scripts/copy-assets.mjs copies a package's .sql files from src/ into dist/ (run by `npm run build`).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it('both build scripts run it', () => {
    const build = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')).scripts.build as string;
    expect(build('package.json')).toMatch(/copy-assets\.mjs/);
    expect(build('apps/receptionist/package.json')).toMatch(/copy-assets\.mjs/);
  });
});
