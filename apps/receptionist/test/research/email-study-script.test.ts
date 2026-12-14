// PANT-2412 (C4.30): the panel script's dry run is repeatable, stays in its directory and uses no network.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../../../scripts/research/email-presentation-panel.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cardea-email-study-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Any connection ends the run with an error.
const offline = join(dir, 'offline.mjs');
writeFileSync(
  offline,
  "import { Socket } from 'node:net';\nSocket.prototype.connect = () => { throw new Error('network'); };\nglobalThis.fetch = () => { throw new Error('network'); };\n",
);

function dryRun(name: string): string {
  const cwd = join(dir, `${name}-cwd`);
  mkdirSync(cwd);
  // The permission model lets it write in its own directory only.
  execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=*',
      `--allow-fs-write=${join(dir, name)}`,
      `--allow-fs-write=${join(dir, name)}/*`,
      '--import',
      offline,
      script,
      '--dry-run',
      '--out',
      join(dir, name),
    ],
    { cwd, stdio: 'pipe' },
  );
  expect(readdirSync(cwd)).toEqual([]);
  expect(readdirSync(join(dir, name))).toEqual(['results.json']);
  return readFileSync(join(dir, name, 'results.json'), 'utf8');
}

describe('the panel script', () => {
  it('dry run is deterministic and offline', () => {
    const first = dryRun('one');
    expect(dryRun('two')).toBe(first);
    const { calls, judgements } = JSON.parse(first);
    expect(calls).toBe(judgements.length);
    expect(calls).toBeLessThanOrEqual(600);
  });
});
