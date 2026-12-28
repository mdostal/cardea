// B3.13 (f3-container-check-ci): a host without a container engine still runs `verify`.
// CARDEA_CONTAINER_ENGINE=none simulates that host; the script prints a skip notice and exits 0
// without building or running anything.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../../../scripts/container-check', import.meta.url));

describe('scripts/container-check', () => {
  it('missing engine prints a skip notice and exits 0', () => {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, CARDEA_CONTAINER_ENGINE: 'none' },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/container-check: skipped: no container engine/);
    expect(result.stdout).not.toMatch(/CONTAINER CHECK OK/);
  });

  it('a named engine that is not installed is also skipped with the notice', () => {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, CARDEA_CONTAINER_ENGINE: 'cardea-no-such-engine' },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/container-check: skipped: no container engine/);
  });
});
