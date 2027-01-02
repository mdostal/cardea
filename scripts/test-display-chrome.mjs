#!/usr/bin/env node
// The display-chrome step of scripts/verify (`npm run test:display-chrome`, PANT-3218). It runs the real-Chrome
// Meet joiner test on the separate display Cardea starts (gamescope headless or Xvfb), so nothing shows on any
// screen. In order:
//   1. the desktop boundary test (apps/receptionist/test/boundary/no-desktop-takeover.test.ts) must pass;
//   2. without a browser or a display program on this machine, the step is skipped (exit 77) with the reason;
//   3. the real-Chrome test runs with one worker and CARDEA_DISPLAY_CHROME=1.
// Its own environment carries no DISPLAY, WAYLAND_DISPLAY, WAYLAND_SOCKET or XAUTHORITY, whatever the shell had.
// Every line it prints starts with "verify display-chrome:".

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BOUNDARY = 'apps/receptionist/test/boundary/no-desktop-takeover.test.ts';
const ON_DISPLAY = 'apps/receptionist/test/adapters/meet-browser-attach-chrome.test.ts';
const SKIP = 77;

const say = (line) => console.log(`verify display-chrome: ${line}`);

const env = { ...process.env };
for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XAUTHORITY']) delete env[name];

function onPath(name) {
  for (const directory of env.PATH?.split(delimiter) ?? []) {
    if (!directory.startsWith('/') || directory.includes('ms-playwright')) continue;
    try {
      accessSync(join(directory, name), constants.X_OK);
      return join(directory, name);
    } catch {
      // Next.
    }
  }
}

function vitest(args, extra = {}) {
  const bin = join(root, 'node_modules', '.bin', 'vitest');
  return spawnSync(bin, ['run', '--project', 'application', ...args], {
    cwd: root,
    env: { ...env, ...extra },
    stdio: 'inherit',
  }).status;
}

say(`1. the desktop boundary test (${BOUNDARY})`);
if (vitest([BOUNDARY]) !== 0) {
  say('the desktop boundary test failed; the real-Chrome test does not run');
  process.exit(1);
}

const browser = ['google-chrome-stable', 'chromium', 'chromium-browser'].find(onPath);
let vulkan = false;
for (let minor = 128; minor < 192 && !vulkan; minor++) vulkan = existsSync(`/dev/dri/renderD${minor}`);
const display =
  (vulkan && onPath('gamescope') ? 'gamescope-headless' : undefined) ?? (onPath('Xvfb') ? 'xvfb' : undefined);
if (!browser) {
  say('skipped: no google-chrome-stable or chromium on PATH');
  process.exit(SKIP);
}
if (!display) {
  say(
    'skipped: no separate display program. Install Xvfb (Arch: sudo pacman -S xorg-server-xvfb; Debian or Ubuntu: sudo apt install xvfb), or gamescope on a machine with a Vulkan device.',
  );
  process.exit(SKIP);
}

say(`2. the real-Chrome test on a hidden ${display} display, with ${browser}, one worker (${ON_DISPLAY})`);
const status = vitest([ON_DISPLAY, '--maxWorkers=1', '--no-file-parallelism'], { CARDEA_DISPLAY_CHROME: '1' });
say(status === 0 ? 'passed' : 'failed');
process.exit(status === 0 ? 0 : 1);
