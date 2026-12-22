import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
/** A Chromium on this machine: named, Playwright's own, or the newest one in Playwright's cache. */
export function findChromium(): string | undefined {
  const named = process.env.CARDEA_MEET_TEST_CHROMIUM || process.env.CARDEA_UI_E2E_CHROMIUM;
  if (named) return named;
  const own = chromium.executablePath();
  if (existsSync(own)) return own;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(cache)) return undefined;
  const builds = readdirSync(cache)
    .filter((name) => /^chromium(?:_headless_shell)?-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) {
    for (const file of [
      join(cache, build, 'chrome-linux64', 'chrome'),
      join(cache, build, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      join(cache, build, 'chrome-linux', 'chrome'),
    ]) {
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}
