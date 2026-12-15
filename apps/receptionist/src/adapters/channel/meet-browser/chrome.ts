import { accessSync, constants, lstatSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

export const BINARY = 'google-chrome-stable';

export function stableChrome(): string | undefined {
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!directory.startsWith('/')) continue;
    const file = join(directory, BINARY);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Continue along PATH.
    }
  }
}

export const profileOf = (dir: string) => resolve(dir, 'chrome');

export function profileReady(dir: string): boolean {
  try {
    const profile = profileOf(dir);
    return lstatSync(profile).isDirectory() && lstatSync(join(profile, 'Local State')).isFile();
  } catch {
    return false;
  }
}

// The operator runs this outside Cardea. No automation or microphone permissions during login.
export function signInCommand(dir: string): string {
  const path = profileOf(dir).replaceAll("'", "'\\''");
  return `${BINARY} --user-data-dir='${path}' https://meet.google.com/`;
}

export function launchOptions(dir: string, executablePath: string) {
  return {
    executablePath,
    headless: false,
    ignoreDefaultArgs: true,
    viewport: null,
    timeout: 30_000,
    args: [
      `--user-data-dir=${profileOf(dir)}`,
      // Private inherited file descriptors for trusted input. No listening debugging port.
      '--remote-debugging-pipe',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,900',
      '--lang=en-US',
    ],
  };
}

export async function openChrome(dir: string) {
  const binary = stableChrome();
  if (!binary || !profileReady(dir) || process.env.CARDEA_TEST === '1') throw new Error('Meet profile unavailable');
  const { chromium } = await import('playwright-core');
  return chromium.launchPersistentContext(profileOf(dir), launchOptions(dir, binary));
}
