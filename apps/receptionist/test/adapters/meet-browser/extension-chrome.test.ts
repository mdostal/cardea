// PANT-3236 (D96): the receptionist's Chrome in extension mode. It is started as a person would start it, with
// no automation, test or debugging switch; a missing extension and a signed-out profile each tell the
// operator what to do, in doctor as in a join. Chrome, the display and the extension link are stand-ins here.
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { ProfileInUseError } from '../../../src/adapters/channel/meet-browser/attach.js';
import { profileOf } from '../../../src/adapters/channel/meet-browser/chrome.js';
import { meetBrowserDescriptor } from '../../../src/adapters/channel/meet-browser/descriptor.js';
import type { DisplayHold } from '../../../src/adapters/channel/meet-browser/display.js';
import type { ExtensionLink, LinkState } from '../../../src/adapters/channel/meet-browser/extension/bridge.js';
import {
  type ExtensionChrome,
  ExtensionMissingError,
  extensionCommand,
  FORBIDDEN_SWITCHES,
  openExtensionChrome,
} from '../../../src/adapters/channel/meet-browser/extension/chrome.js';
import type { JoinerCheck } from '../../../src/meetings/joiner-check.js';
import { testHomeRoot } from '../../support/test-home.js';

/** A receptionist folder whose Chrome profile exists, as after the operator's one sign-in. */
function desk() {
  const dir = join(testHomeRoot(), 'desk');
  mkdirSync(profileOf(dir), { recursive: true });
  writeFileSync(join(profileOf(dir), 'Local State'), '{}');
  return dir;
}

const display = (): DisplayHold & { acquired: number } => {
  const hold = {
    acquired: 0,
    acquire: async () => {
      hold.acquired++;
      return { adapter: 'xvfb' as const, display: ':99', env: { DISPLAY: ':99' } };
    },
    current: () => undefined,
    check: () => ({ ok: true as const, adapter: 'xvfb' as const }),
    release: async () => {},
  };
  return hold as never;
};

/** Chrome: records how it was started and whether it was stopped. */
function chrome(onStart?: () => void) {
  const started: { binary: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const kills: string[] = [];
  const spawn = ((binary: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    started.push({ binary, args, env: options.env });
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as string | null,
      kill(signal: string) {
        kills.push(signal);
        child.signalCode = signal;
        child.emit('exit');
        return true;
      },
    });
    onStart?.();
    return child;
  }) as never;
  return { spawn, started, kills };
}

/** The extension link: `connected` once Chrome started when `comes` says so. */
function bridge(comes: LinkState, already = false) {
  let state: LinkState = already ? 'connected' : 'missing';
  let released = 0;
  const link = {
    state: () => state,
    waitFor: async () => state,
    probe: async () => 'signed_in' as const,
  } as unknown as ExtensionLink;
  return {
    arrive: () => {
      state = comes;
    },
    released: () => released,
    open: async () => ({
      link,
      release: async () => {
        released++;
      },
    }),
  };
}

it('starts an ordinary Chrome: no automation, test or debugging switch, no extension loaded from the command line', () => {
  const { args } = extensionCommand('/opt/cardea/desk', '/usr/bin/google-chrome-stable');
  for (const arg of args) for (const forbidden of FORBIDDEN_SWITCHES) expect(arg).not.toMatch(forbidden);
  expect(args).toContain(`--user-data-dir=${profileOf('/opt/cardea/desk')}`);
});

it('connects to the extension in the Chrome it started on the display, and stops that Chrome on close', async () => {
  const dir = desk();
  const link = bridge('connected');
  const browser = chrome(link.arrive);
  const hold = display();
  const opened = await openExtensionChrome(dir, {
    port: 47_831,
    display: hold,
    binary: '/usr/bin/google-chrome-stable',
    spawn: browser.spawn,
    bridge: link.open,
  });
  expect(browser.started).toHaveLength(1);
  expect(browser.started[0]?.env).toEqual({ DISPLAY: ':99' });
  for (const arg of browser.started[0]?.args ?? []) for (const bad of FORBIDDEN_SWITCHES) expect(arg).not.toMatch(bad);
  expect(await opened.account()).toBe('signed_in');
  await expect(opened.newPage()).rejects.toThrow(/opens the meeting itself/);
  await opened.close();
  await opened.close();
  expect(browser.kills).toEqual(['SIGTERM']);
  expect(link.released()).toBe(1);
});

it('refuses the operator’s connected Chrome without opening a meeting or probe', async () => {
  const link = bridge('connected', true);
  const browser = chrome();
  const hold = display();
  await expect(
    openExtensionChrome(desk(), {
      port: 47_831,
      display: hold,
      binary: '/usr/bin/google-chrome-stable',
      spawn: browser.spawn,
      bridge: link.open,
    }),
  ).rejects.toThrow(ProfileInUseError);
  expect([browser.started.length, hold.acquired, browser.kills.length, link.released()]).toEqual([0, 0, 0, 1]);
});

it('tells the operator how to load the extension when it does not connect, and how to reload an old one', async () => {
  const dir = desk();
  for (const state of ['missing', 'outdated'] as const) {
    const link = bridge(state);
    const browser = chrome(link.arrive);
    const failed = await openExtensionChrome(dir, {
      port: 47_831,
      display: display(),
      binary: '/usr/bin/google-chrome-stable',
      spawn: browser.spawn,
      bridge: link.open,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ExtensionMissingError);
    const { fix, message } = failed as ExtensionMissingError;
    expect(fix).toContain('chrome://extensions');
    if (state === 'missing') {
      expect(message).toMatch(/not connected/);
      expect(fix).toContain('Load unpacked');
      expect(fix).toContain(join(dir, 'meet-extension'));
    } else {
      expect(message).toMatch(/another Cardea version/);
      expect(fix).toMatch(/reload Cardea Meet/);
    }
    expect(browser.kills).toEqual(['SIGTERM']);
    expect(link.released()).toBe(1);
  }
});

const voice: TtsAdapter = {
  id: 'fixture',
  formats: ['wav'],
  maxChars: 100,
  speak: async () => ({ audio: Buffer.alloc(0), format: 'wav' }),
};

/** Doctor's check of a receptionist in extension mode, with Chrome on PATH. */
async function doctor(open: () => Promise<ExtensionChrome>) {
  const dir = desk();
  const bin = join(testHomeRoot(), 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'google-chrome-stable'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'google-chrome-stable'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  const descriptor = meetBrowserDescriptor({
    tts: async () => voice,
    holdDisplay: () => display(),
    openExtensionChrome: open,
    proveDisplay: async () => true,
  });
  const channel = (await descriptor.create({ id: 'studio', dir } as Parameters<typeof descriptor.create>[0], {
    google_meet_chrome: 'extension',
  })) as {
    check(depth: 'usable'): Promise<JoinerCheck>;
    setup(): string;
    dispose(): Promise<void>;
  };
  try {
    return { dir, result: await channel.check('usable'), setup: channel.setup() };
  } finally {
    await channel.dispose();
    vi.unstubAllEnvs();
  }
}

const opened = (account: 'signed_in' | 'signed_out' | 'unknown') => {
  const closed = { count: 0 };
  const chromeOf = {
    account: async () => account,
    close: async () => {
      closed.count++;
    },
  } as unknown as ExtensionChrome;
  return { closed, open: async () => chromeOf };
};

it('doctor passes with the signed-in profile and the extension connected, and closes that Chrome', async () => {
  const signedIn = opened('signed_in');
  const { result, setup, dir } = await doctor(signedIn.open);
  expect(result.ok).toBe(true);
  expect(result.ok && result.says).toMatch(/signed-in Chrome with the Cardea extension/);
  expect(signedIn.closed.count).toBe(1);
  // Setup prints the folder to load and how to sign in, never a password prompt.
  expect(setup).toContain(join(dir, 'meet-extension'));
  expect(setup).toContain('Load unpacked');
  expect(setup).not.toMatch(/google_password/i);
});

it('doctor says how to sign in when the profile is signed out', async () => {
  const signedOut = opened('signed_out');
  const { result } = await doctor(signedOut.open);
  expect(result.ok).toBe(false);
  expect(!result.ok && result.reason).toMatch(/signed out of Google/);
  expect(!result.ok && result.fix).toMatch(/Sign in to the receptionist's Google account/);
  expect(signedOut.closed.count).toBe(1);
});

it('doctor says how to load the extension when it is missing', async () => {
  const { result } = await doctor(async () => {
    throw new ExtensionMissingError('missing', 'Load unpacked from the folder.');
  });
  expect(result).toEqual({
    ok: false,
    reason: "the Cardea Meet extension is not connected in the receptionist's Chrome profile.",
    fix: 'Load unpacked from the folder.',
  });
});

it('doctor reports an unknown account without claiming a signed-in profile', async () => {
  const unknown = opened('unknown');
  expect((await doctor(unknown.open)).result).toMatchObject({ ok: false, reason: expect.stringMatching(/unknown/) });
  expect(unknown.closed.count).toBe(1);
});

it('refuses a locked sign-in profile before starting Chrome even if the extension is silent', async () => {
  const dir = desk();
  symlinkSync('localhost-1234', join(profileOf(dir), 'SingletonLock'));
  const browser = chrome();
  await expect(
    openExtensionChrome(dir, {
      port: 0,
      display: display(),
      binary: '/usr/bin/google-chrome-stable',
      spawn: browser.spawn,
      bridge: bridge('missing').open,
    }),
  ).rejects.toThrow(ProfileInUseError);
  expect(browser.started).toHaveLength(0);
});
