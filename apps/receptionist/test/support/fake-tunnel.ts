// Builds a cloudflared provider that runs test/support/fake-cloudflared.mjs through node with a plan.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CloudflaredOptions, cloudflaredProvider } from '../../src/tunnel/cloudflared.js';

const FAKE = fileURLToPath(new URL('./fake-cloudflared.mjs', import.meta.url));

export interface FakeRun {
  url?: string;
  exitAfterMs?: number;
  exitCode?: number;
  grandchild?: boolean;
}

export interface FakeStart {
  env: string[];
  args: string[];
  pid: number;
  grandchild?: number;
}

export function fakeCloudflared(runs: FakeRun[], options: Partial<CloudflaredOptions> = {}) {
  const dir = mkdtempSync(join(process.env.TMPDIR as string, 'fake-cloudflared-'));
  const planPath = join(dir, 'plan.json');
  const envOut = join(dir, 'starts.jsonl');
  writeFileSync(planPath, JSON.stringify({ state: join(dir, 'state'), envOut, runs }));
  const provider = cloudflaredProvider({
    binary: process.execPath,
    prefixArgs: [FAKE, planPath],
    workDir: dir,
    ...options,
  });
  const starts = (): FakeStart[] =>
    readFileSync(envOut, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as FakeStart);
  return { provider, starts, dir };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const LOCAL = { host: '127.0.0.1', port: 18080 };
