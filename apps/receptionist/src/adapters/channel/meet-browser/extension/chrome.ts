// Extension mode for Google Meet (D96, PANT-3236). The operator signs in once in the receptionist's own
// Chrome profile and loads the Cardea extension there; for each meeting Cardea starts that Chrome as a
// person would, and the extension opens and runs the meeting in it.
//
// Rules.
// - The command line carries no automation, test or debugging switch: no --enable-automation, no
//   --remote-debugging-*, no headless, no --test-type, no --no-sandbox, no fake media, no
//   --load-extension, no AutomationControlled. The extension is the operator's, loaded by hand.
// - Google credentials stay in Chrome. Cardea never reads the profile's cookies; the extension has no
//   permission to.
// - Chrome draws on the service's display (display.ts), as in attach mode.
import { type ChildProcess, spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { DESKTOP_SAFE_SWITCHES, ProfileInUseError } from '../attach.js';
import { chromeForScope, profileOf, profileReady, signInCommand } from '../chrome.js';
import type { DisplayHold } from '../display.js';
import type { MeetBrowser } from '../google-meet.js';
import { acquireBridge, type ExtensionLink, type LinkState } from './bridge.js';
import { type ExtensionIdentity, writeExtension } from './bundle.js';
import { extensionMeetPage } from './page.js';

/** The port of the bridge unless `extension_port` says otherwise. */
export const DEFAULT_EXTENSION_PORT = 47_831;
const CONNECT_MS = 30_000;
const STOP_MS = 5_000;

/** Switches no Chrome that joins a meeting may carry in extension mode (tested). */
export const FORBIDDEN_SWITCHES = [
  /^--enable-automation/,
  /^--remote-debugging/,
  /^--headless/,
  /^--test-type/,
  /^--no-sandbox/,
  /^--use-fake-/,
  /^--load-extension/,
  /^--disable-extensions/,
  /AutomationControlled/,
] as const;

/** The program and arguments of the receptionist's Chrome in extension mode: an ordinary Chrome. */
export function extensionCommand(dir: string, binary: string): { binary: string; args: string[] } {
  return {
    binary,
    args: [
      `--user-data-dir=${profileOf(dir)}`,
      ...DESKTOP_SAFE_SWITCHES,
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=1280,900',
      '--lang=en-US',
    ],
  };
}

/** What the operator does when the extension is not there: printed by doctor, setup and a failed join. */
export function extensionSteps(dir: string, folder: string): string {
  return [
    `Open the receptionist's Chrome with: ${signInCommand(dir)}`,
    'In that window go to chrome://extensions, turn on Developer mode, choose Load unpacked',
    `and pick the folder ${folder}. Close the window, then run cardea doctor again.`,
  ].join(' ');
}

/** What the operator does when the profile is signed out of Google. */
export function signInSteps(dir: string): string {
  return `Open the receptionist's Chrome with: ${signInCommand(dir)} Sign in to the receptionist's Google account in that window, close it, then run cardea doctor again.`;
}

/** The extension did not connect from the receptionist's Chrome. */
export class ExtensionMissingError extends Error {
  constructor(
    readonly state: Exclude<LinkState, 'connected'>,
    readonly fix: string,
  ) {
    super(
      state === 'outdated'
        ? "the Cardea Meet extension in the receptionist's Chrome is from another Cardea version; reload it at chrome://extensions"
        : "the Cardea Meet extension is not connected in the receptionist's Chrome profile",
    );
    this.name = 'ExtensionMissingError';
  }
}

export interface ExtensionChrome extends MeetBrowser {
  /** Whether the profile is signed in to Google, as Meet shows it. */
  account(): Promise<'signed_in' | 'signed_out' | 'unknown'>;
  readonly link: ExtensionLink;
}

export interface ExtensionChromeOptions {
  port: number;
  display: DisplayHold;
  /** Test seams. */
  binary?: string;
  spawn?: typeof spawn;
  connectMs?: number;
  bridge?: (identity: ExtensionIdentity) => ReturnType<typeof acquireBridge>;
}

const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (gone(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(gone(child)), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** Only a Chrome started here may open meeting or doctor windows. */
export async function openExtensionChrome(dir: string, opts: ExtensionChromeOptions): Promise<ExtensionChrome> {
  const binary = opts.binary ?? chromeForScope(dir);
  if (!binary || !profileReady(dir) || (process.env.CARDEA_TEST === '1' && !opts.binary))
    throw new Error('Meet profile unavailable');
  // Chrome's lock is a symlink to a host/PID string, so existsSync would miss it.
  if (lstatSync(join(profileOf(dir), 'SingletonLock'), { throwIfNoEntry: false })) throw new ProfileInUseError();
  const identity = writeExtension(dir, opts.port);
  const { link, release } = await (opts.bridge ?? acquireBridge)(identity);
  let child: ChildProcess | undefined;
  try {
    if (link.state() === 'connected') throw new ProfileInUseError();
      const { env } = await opts.display.acquire();
      const { args } = extensionCommand(dir, binary);
      if (link.state() === 'connected') throw new ProfileInUseError();
      child = (opts.spawn ?? spawn)(binary, args, { env, stdio: 'ignore' });
      child.on('error', () => {});
      const state = await link.waitFor(opts.connectMs ?? CONNECT_MS);
      if (gone(child)) throw child.exitCode === 0 ? new ProfileInUseError() : new Error('Chrome did not start');
      if (state !== 'connected')
        throw new ExtensionMissingError(
          state,
          state === 'outdated'
            ? `Open the receptionist's Chrome with: ${signInCommand(dir)} Go to chrome://extensions and reload Cardea Meet, close the window, then run cardea doctor again.`
            : extensionSteps(dir, identity.folder),
        );
  } catch (error) {
    await stop(child);
    await release();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    link,
    newPage: (): Promise<Page> => Promise.reject(new Error('extension mode opens the meeting itself')),
    openMeet(capture) {
      const page = extensionMeetPage(link, capture);
      return { tab: page.tab as unknown as Pick<Page, 'evaluate'>, page };
    },
    account: () => link.probe().catch(() => 'unknown' as const),
    close() {
      closing ??= (async () => {
        await stop(child);
        await release();
      })();
      return closing;
    },
  };
}

async function stop(child: ChildProcess | undefined) {
  if (!child || gone(child)) return;
  child.kill('SIGTERM');
  if (!(await exited(child, STOP_MS))) child.kill('SIGKILL');
}
