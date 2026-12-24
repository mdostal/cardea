// `cardea demo` (PANT-3399): the demo build served on 127.0.0.1 under the operator UI's CSP, a path
// that is no file answered with the page (the demo routes by hash, so only a stray reload needs it),
// nothing outside the build, and a plain error naming the build command when there is no build.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEMO_BUILD_COMMAND, serveDemo } from '../../../src/control/ui/demo.js';
import { UI_CSP } from '../../../src/control/ui/static.js';
import { runDemo } from '../../../src/operations/interactive/demo.js';
import { cardea } from '../../cli/helpers.js';

const scratch = mkdtempSync(join(tmpdir(), 'cardea-demo-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function build(): string {
  const dist = join(scratch, 'dist-demo');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Cardea demo</title>');
  writeFileSync(join(dist, 'assets', 'index.js'), 'console.log("demo")');
  writeFileSync(join(scratch, 'secret.txt'), 'outside the build');
  return dist;
}

describe('the browser demo server', () => {
  it('serves the build on this machine under the CSP, and nothing outside it', async () => {
    const demo = await serveDemo({ dist: build() });
    try {
      expect(demo.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const page = await fetch(demo.url);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(page.headers.get('content-security-policy')).toBe(UI_CSP);
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await page.text()).toContain('Cardea demo');

      const script = await fetch(new URL('assets/index.js', demo.url));
      expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(await script.text()).toContain('demo');

      // A screen path reloaded gets the page; a path out of the build gets the page, never the file.
      expect(await (await fetch(new URL('settings/setup', demo.url))).text()).toContain('Cardea demo');
      expect(await (await fetch(new URL('%2e%2e/secret.txt', demo.url))).text()).not.toContain('outside');
      expect((await fetch(demo.url, { method: 'POST' })).status).toBe(405);
    } finally {
      await demo.close();
    }
  });

  it('names the build command when the demo is not built', async () => {
    await expect(serveDemo({ dist: join(scratch, 'missing') })).rejects.toThrow(DEMO_BUILD_COMMAND);
  });

  it('is a command, and a port that is not one is refused', async () => {
    const run = await cardea({}, 'demo', '--port', 'eighty');
    expect(run.exitCode).toBe(1);
    expect(run.err).toContain('Not a port: eighty');
  });

  it('prints the address and how to stop it', async () => {
    const lines: string[] = [];
    const dist = build();
    const demo = await runDemo(
      { port: '0' },
      { write: (text) => lines.push(text), serve: (o) => serveDemo({ ...o, dist }) },
    );
    try {
      expect(lines.join('')).toContain(`The Cardea demo is at ${demo.url}`);
      expect(lines.join('')).toContain('Ctrl-C stops the demo');
      expect(lines.join('')).toContain('cardea setup browser');
      expect((await fetch(demo.url)).status).toBe(200);
    } finally {
      await demo.close();
    }
  });
});
