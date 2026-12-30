// The wait for a version that was just started: long enough for a small device, and over by the clock.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HEALTH_WAIT_SECONDS, healthWaitScript } from '../../src/update/services.js';

const wait = (once: string, seconds: number, ...args: string[]) =>
  spawnSync('sh', ['-c', healthWaitScript(once, seconds), 'sh', ...args], { timeout: 60_000 }).status;

it('gives a started version three minutes', () => {
  expect(HEALTH_WAIT_SECONDS).toBe(180);
  expect(healthWaitScript('true')).toContain('+180))');
});

it('answers as soon as the version does, though the first question failed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-health-'));
  try {
    // The first question makes the folder and fails, the second finds it.
    expect(wait('[ -d "$1" ] || { mkdir "$1"; false; }', 60, join(dir, 'asked'))).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('gives up when the time is over', () => {
  expect(wait('false', 2)).toBe(1);
});
