// @vitest-environment node
// `npm run ui:e2e` must be safe where no browser is installed: point Playwright at an empty browser
// directory and the smoke prints the skip line and exits 0, without building or starting anything.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));

describe('UI.27 browser smoke', () => {
  it('smoke skips cleanly without a browser', () => {
    const browsers = mkdtempSync(join(tmpdir(), 'operator-ui-no-browsers-'));
    const result = spawnSync(process.execPath, ['e2e/smoke.spec.ts'], {
      cwd: root,
      env: { ...process.env, CARDEA_UI_E2E_CHROMIUM: '', PLAYWRIGHT_BROWSERS_PATH: browsers },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('skipped: no browser installed');
  });
});
