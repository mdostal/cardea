import { expect, it } from 'vitest';
import { BINARY, launchOptions } from '../../src/adapters/channel/meet-browser/chrome.js';

it('S10.01 uses stable Chrome, a private transport and one persistent profile per scope', () => {
  expect(BINARY).toBe('google-chrome-stable');
  const options = launchOptions('/desk', BINARY);
  expect(options).toMatchObject({ headless: false, ignoreDefaultArgs: true, executablePath: BINARY, viewport: null });
  expect(options.args).toEqual([
    '--user-data-dir=/desk/chrome',
    '--remote-debugging-pipe',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--window-size=1280,900',
    '--lang=en-US',
  ]);
  expect(launchOptions('/other', BINARY).args[0]).toBe('--user-data-dir=/other/chrome');
});

it('S10.01 excludes a debugging port, test mode, headless mode and sandbox overrides', () => {
  const switches = launchOptions('/desk', BINARY).args.map((arg) => arg.split('=', 1)[0]);
  expect(switches).toContain('--remote-debugging-pipe');
  // No switch masks that the browser is remote-controlled (D257).
  for (const forbidden of [
    '--remote-debugging-port',
    '--test-type',
    '--headless',
    '--no-sandbox',
    '--disable-blink-features',
  ]) {
    expect(switches).not.toContain(forbidden);
  }
});
