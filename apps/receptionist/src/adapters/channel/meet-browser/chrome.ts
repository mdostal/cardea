import { accessSync, constants, lstatSync, readdirSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { allowlistedEnv } from './display.js';
import { chromeFile } from './install.js';

export const BINARY = 'google-chrome-stable';

export function stableChrome(home?: string): string | undefined {
  if (home) {
    const local = join(home, 'chrome-stable', chromeFile);
    try {
      accessSync(local, constants.X_OK);
      return local;
    } catch {
      /* Try PATH. */
    }
  }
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

// Adapter scopes are <home>/receptionists/<slug>/adapters/<id> (core/scopes.ts).
export const chromeForScope = (dir: string) => stableChrome(resolve(dir, '../../../..'));
export const profileOf = (dir: string) => resolve(dir, 'chrome');

/**
 * True once Chrome has been started on the receptionist's own profile: the folder exists and holds something.
 * The sign-in view makes the folder empty, and only a Chrome that ran writes into it. Cardea does not look at
 * what Chrome keeps there.
 */
export function profileReady(dir: string): boolean {
  try {
    const profile = profileOf(dir);
    return lstatSync(profile).isDirectory() && readdirSync(profile).length > 0;
  } catch {
    return false;
  }
}

// The operator runs this outside Cardea. No automation or microphone permissions during login. The
// password store is the profile's own (`basic`), the same one the Chrome on the separate display uses: that Chrome has no
// session bus to reach a desktop keyring, and a sign-in kept in the keyring would be unreadable to it.
export function signInCommand(dir: string): string {
  const path = profileOf(dir).replaceAll("'", "'\\''");
  return `${BINARY} --user-data-dir='${path}' --password-store=basic https://meet.google.com/`;
}

export function launchOptions(dir: string, executablePath: string) {
  return {
    executablePath,
    // Launch mode never gets a display (display.ts): the separate display is for attach mode only, and the
    // desktop is never inherited. Without one, a launched Chrome does not open; launch is for tests only.
    env: allowlistedEnv(process.env),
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
      '--window-size=1280,900',
      '--lang=en-US',
    ],
  };
}

/** Thrown when no Google Chrome Stable is found: none set up by Cardea, none on the service's PATH. */
export class ChromeMissingError extends Error {
  constructor() {
    super('no Google Chrome Stable found for the Meet browser');
    this.name = 'ChromeMissingError';
  }
}

export async function openChrome(dir: string) {
  const binary = chromeForScope(dir);
  if (process.env.CARDEA_TEST === '1') throw new Error('Meet profile unavailable');
  if (!binary) throw new ChromeMissingError();
  if (!profileReady(dir)) throw new Error('Meet profile unavailable');
  return chromium.launchPersistentContext(profileOf(dir), launchOptions(dir, binary));
}
