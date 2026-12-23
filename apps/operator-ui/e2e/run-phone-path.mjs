#!/usr/bin/env node
// The `ui:e2e:phone` step of scripts/verify (`npm run ui:e2e:phone -w @cardea/operator-ui`, S12.13 and S12.14):
// the phone path end to end in `e2e/phone-path.e2e.ts`, after `npm run build`. It needs a Chromium that
// launches, python3 with its `pty` module (the real terminal of `cardea ui pair`) and openssl (the run's CA);
// without one of them the step is skipped (exit 77) with the reason, which fails verification, never passes it.
// Every line it prints starts with "verify ui:e2e:phone:".
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = 77;
const say = (line) => console.log(`verify ui:e2e:phone: ${line}`);
const runs = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;

async function browserLaunches() {
  try {
    const browser = await chromium.launch({
      args: ['--disable-gpu'],
      executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
    });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

if (!(await browserLaunches())) {
  say(
    'skipped: no browser installed. Run npx playwright-core install chromium-headless-shell, or point CARDEA_UI_E2E_CHROMIUM at a Chromium binary.',
  );
  process.exit(SKIP);
}
if (!runs('python3', ['-I', '-c', 'import pty'])) {
  say('skipped: no python3 with its pty module, which gives cardea ui pair a real terminal');
  process.exit(SKIP);
}
if (!runs('openssl', ['version'])) {
  say("skipped: no openssl, which makes the run's CA");
  process.exit(SKIP);
}

const vitest = join(app, '..', '..', 'node_modules', '.bin', 'vitest');
const status = spawnSync(vitest, ['run', '--config', 'e2e/vitest.config.ts', 'e2e/phone-path.e2e.ts'], {
  cwd: app,
  stdio: 'inherit',
}).status;
say(status === 0 ? 'passed' : 'failed');
process.exit(status === 0 ? 0 : 1);
