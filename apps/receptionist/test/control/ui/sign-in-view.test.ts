import { expect, it, vi } from 'vitest';
import { attachChrome } from '../../../src/adapters/channel/meet-browser/attach.js';
import { createDisplay } from '../../../src/adapters/channel/meet-browser/display.js';
import { castSignIn } from '../../../src/adapters/channel/meet-browser/sign-in-view.js';
import { cardeaWith } from '../../cli/helpers.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

it('requires an approved scoped UI session, binds frames and input to it, and consumes approval once', async () => {
  const home = await initialised();
  const input = vi.fn(),
    close = vi.fn();
  const openSignIn = vi.fn(async () => ({ frame: async () => 'private-image', input, close }));
  const app = uiServer(home, { openSignIn });
  const { token } = await signIn(app, home);
  const other = await signIn(app, home);
  const run = await cardeaWith(
    { isTerminal: true },
    { CARDEA_HOME: home },
    'ui',
    'pair',
    '--approve-joiner-sign-in',
    'studio',
  );
  const approval = run.out.trim().split('\n').at(-1);
  expect(approval).toMatch(/^[a-f0-9]{32}$/);
  const post = (action: unknown, bearer = token, slug = 'studio', origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/ui/joiner-sign-in',
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload: { slug, action },
    });
  expect((await post({ approval }, operatorTokenOf(home))).statusCode).toBe(403);
  expect((await post({ approval }, token, 'annex')).statusCode).toBe(403);
  expect((await post({ approval }, token, 'studio', 'https://outside.invalid')).statusCode).toBe(403);
  expect(openSignIn).not.toHaveBeenCalled();
  const result = await post({ approval });
  expect(result.statusCode, result.body).toBe(200);
  const { id } = result.json();
  expect((await post({ id, event: 'frame' }, other.token)).statusCode).toBe(403);
  const image = await post({ id, event: 'frame' });
  expect(image.headers['cache-control']).toBe('no-store');
  expect(image.json()).toEqual({ frame: 'private-image' });
  expect((await post({ id, event: { key: 'a' } })).statusCode).toBe(200);
  expect(input).toHaveBeenCalledWith({ key: 'a' });
  await post({ id, event: 'close' });
  expect(close).toHaveBeenCalledOnce();
  expect((await post({ approval })).statusCode).toBe(403);
});

const binary = process.env.CARDEA_CAST_TEST_CHROME;
it.runIf(binary)(
  'answers a scripted second step on real Chrome on a separate display with only CDP clicks and keys',
  async () => {
    const display = createDisplay({ choice: 'xvfb', existingOk: false });
    try {
      const { env } = await display.acquire();
      const chrome = await attachChrome(String(process.env.CARDEA_HOME), {
        binary: String(binary),
        env,
        ownedOnly: true,
        extraArgs: ['--disable-gpu', '--no-sandbox'],
      });
      try {
        const page = await chrome.newPage();
        await page.route('**/*', (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: `<input style="width:300px;height:80px"><button onclick="const field=document.querySelector('input');this.innerText=field.value==='4'?'Signed in':'Verify';field.value=''">Next</button>`,
          }),
        );
        await page.goto('https://accounts.google.com/');
        const view = await castSignIn(page, async () => {});
        expect(await view.frame()).toMatch(/^\/9j/);
        await view.input({ x: 0.1, y: 0.05 });
        await view.input({ key: 'a' });
        expect(await page.locator('input').inputValue()).toBe('a');
        await view.input({ key: 'Tab' });
        await view.input({ key: 'Enter' });
        expect(await page.locator('button').innerText()).toBe('Verify');
        await view.input({ x: 0.1, y: 0.05 });
        await view.input({ key: '4' });
        expect(await page.locator('input').inputValue()).toBe('4');
        await view.input({ key: 'Tab' });
        await view.input({ key: 'Enter' });
        expect(await page.locator('button').innerText()).toBe('Signed in');
        await view.close();
      } finally {
        await chrome.close();
      }
    } finally {
      await display.stop();
    }
  },
);
