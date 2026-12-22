// PANT-2851: Google Meet opens in an ordinary Chrome that Cardea attaches to. Its command line carries
// no automation or test switch, and its debugging port is on loopback only.

import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  attachChrome,
  attachCommand,
  isLoopbackAddress,
  loopbackOnly,
  NotLoopbackDebuggingError,
} from '../../src/adapters/channel/meet-browser/attach.js';
import { BINARY } from '../../src/adapters/channel/meet-browser/chrome.js';
import { meetChromeText } from '../../src/adapters/channel/meet-browser/descriptor.js';
import { MeetBrowserSettingsSchema } from '../../src/adapters/channel/meet-browser/settings.js';
import { testHomeRoot } from '../support/test-home.js';

const FORBIDDEN = [
  '--enable-automation',
  '--headless',
  '--remote-debugging-pipe',
  '--no-sandbox',
  '--test-type',
  '--disable-blink-features',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--disable-web-security',
  '--ignore-certificate-errors',
];

it('starts stable Chrome on the receptionist profile with a port on 127.0.0.1 and no automation switch', () => {
  const { binary, args } = attachCommand('/desk', { binary: BINARY });
  expect(binary).toBe('google-chrome-stable');
  expect(args).toEqual([
    '--user-data-dir=/desk/chrome',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    // Off the operator's desktop (PANT-3218): its own X display, no sound, no keyring, no notifications.
    '--ozone-platform=x11',
    '--mute-audio',
    '--password-store=basic',
    '--disable-notifications',
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1280,900',
    '--lang=en-US',
    'about:blank',
  ]);
  const switches = args.map((arg) => arg.split('=', 1)[0]);
  for (const forbidden of FORBIDDEN) expect(switches, forbidden).not.toContain(forbidden);
  expect(args.filter((arg) => arg.startsWith('--remote-debugging-address='))).toEqual([
    '--remote-debugging-address=127.0.0.1',
  ]);
  expect(args.join(' ')).not.toMatch(/automation|headless|for-testing/i);
});

it('refuses a debugging address that is not loopback, before anything starts', async () => {
  for (const address of ['127.0.0.1', '127.0.0.2', '::1']) expect(isLoopbackAddress(address), address).toBe(true);
  const elsewhere = [
    '0.0.0.0',
    '::',
    '192.0.2.10',
    '198.51.100.7',
    'localhost',
    '',
    '127.0.0.1.example',
    'host.example',
  ];
  for (const address of elsewhere) {
    expect(isLoopbackAddress(address), address).toBe(false);
    expect(() => attachCommand('/desk', { binary: BINARY, address }), address).toThrow(NotLoopbackDebuggingError);
  }

  // A Chrome stand-in that leaves a trace when anything runs it.
  const home = testHomeRoot();
  const trace = join(home, 'chrome-ran');
  const fake = join(home, 'fake-chrome');
  writeFileSync(fake, `#!/bin/sh\necho ran > '${trace}'\n`);
  chmodSync(fake, 0o755);
  await expect(attachChrome(home, { binary: fake, address: '0.0.0.0', env: {} })).rejects.toThrow(
    NotLoopbackDebuggingError,
  );
  expect(existsSync(trace)).toBe(false);
});

it('joins through the extension by default and keeps attach and the test-control launch as choices', () => {
  expect(MeetBrowserSettingsSchema.parse({}).google_meet_chrome).toBe('extension');
  expect(MeetBrowserSettingsSchema.parse({ google_meet_chrome: 'attach' }).google_meet_chrome).toBe('attach');
  expect(MeetBrowserSettingsSchema.parse({ google_meet_chrome: 'launch' }).google_meet_chrome).toBe('launch');
  expect(MeetBrowserSettingsSchema.safeParse({ google_meet_chrome: 'headless' }).success).toBe(false);
  expect(meetChromeText('attach').join(' ')).toContain('127.0.0.1');
  expect(meetChromeText('launch').join(' ')).toMatch(/tests only/);
});

const listening = (host: string) =>
  new Promise<Server>((resolve) => {
    const server = createServer();
    server.listen(0, host, () => resolve(server));
  });
const portOf = (server: Server) => (server.address() as { port: number }).port;

it.skipIf(!existsSync('/proc/net/tcp'))('tells a port on loopback from one open to other machines', async () => {
  const here = await listening('127.0.0.1');
  const everywhere = await listening('0.0.0.0');
  try {
    expect(loopbackOnly(portOf(here))).toBe(true);
    expect(loopbackOnly(portOf(everywhere))).toBe(false);
  } finally {
    here.close();
    everywhere.close();
  }
});
