// D44: Cardea runs no GitHub Actions. Fails if a .github/workflows directory
// exists or any YAML file in the repo has a top-level `on:` key.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const SKIP = new Set(['.git', 'node_modules', 'dist', 'coverage']);
// A top-level `on` key, bare or quoted, at column 0.
const TOP_LEVEL_ON = /^(['"]?)on\1\s*:/m;

function yamlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : yamlFiles(path);
    return /\.ya?ml$/.test(entry.name) ? [path] : [];
  });
}

function findWorkflows(root: string): string[] {
  const found: string[] = [];
  if (existsSync(join(root, '.github/workflows'))) found.push('.github/workflows');
  for (const file of yamlFiles(root)) {
    if (TOP_LEVEL_ON.test(readFileSync(file, 'utf8'))) found.push(relative(root, file));
  }
  return found;
}

describe('no GitHub Actions', () => {
  it('no workflow directory or workflow file exists', () => {
    expect(findWorkflows(repoRoot)).toEqual([]);
  });

  it('fails on a planted workflow', () => {
    const copy = mkdtempSync(join(tmpdir(), 'cardea-no-workflows-'));
    cpSync(repoRoot, copy, {
      recursive: true,
      filter: (src) => !SKIP.has(relative(repoRoot, src).split('/')[0] ?? ''),
    });
    expect(findWorkflows(copy)).toEqual([]);
    mkdirSync(join(copy, '.github/workflows'), { recursive: true });
    writeFileSync(join(copy, '.github/workflows/x.yml'), 'name: x\non:\n  push:\njobs: {}\n');
    expect(findWorkflows(copy)).toEqual(['.github/workflows', '.github/workflows/x.yml']);
  });

  it('catches a workflow-shaped YAML file outside .github/workflows', () => {
    const copy = mkdtempSync(join(tmpdir(), 'cardea-no-workflows-'));
    writeFileSync(join(copy, 'stray.yaml'), "'on':\n  workflow_dispatch:\n");
    writeFileSync(join(copy, 'fine.yml'), 'jobs:\n  on: nested keys are fine\n');
    expect(findWorkflows(copy)).toEqual(['stray.yaml']);
  });
});
