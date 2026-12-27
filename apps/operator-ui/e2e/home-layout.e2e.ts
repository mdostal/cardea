// A shorter Home with one thing to do, and a one-line top bar on a phone (PANT-3645), in a signed-in browser against
// the real service. At 390, 768, 1280 x 720 and 1440 px, light and dark: nothing scrolls sideways and no text fails
// contrast (axe); on a phone the top bar is one line no taller than 56 px and the bar at the bottom covers the end of
// no page; between 700 and 1024 px the menu is a rail of icons with their names; Home offers one main thing to do,
// with "Switch answering on" only as the last step of "Get it ready", and the sections used less come last, closed.
//
// PANT-3648: with nothing waiting, "Waiting for you" is one line, and the title and first open step of "Get it ready"
// are on the first screen at 1440 x 900, 1280 x 720, 800 x 900 and 390 x 844, without scrolling.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves the pictures, `home-<width>-<light|dark>.png`.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const shots = process.env.CARDEA_UI_E2E_SHOTS;
const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;

/** The widths of the ticket; the laptop one is 720 px high. */
const SIZES = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
] as const;

/** The screens on which "Get it ready" must show without scrolling (PANT-3648). */
const FIRST_SCREEN = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 800, height: 900 },
  { width: 390, height: 844 },
] as const;

/** The pages whose end must not hide behind the bar at the bottom on a phone. */
const PAGES = ['/home', '/talk', '/calls', '/calendar', '/contacts', '/roles', '/settings'];

let browser: Browser;
let phone: LivePhone;
beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone();
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

async function signIn(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, bypassCSP: true });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (error) => process.stdout.write(`    page error: ${error.message}\n`));
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.shell-top .shell-who').waitFor();
  return page;
}

async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', `/ui${to}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.locator('#screen-title, main h1').first().waitFor();
  await page.waitForTimeout(400);
}

/** Text that fails contrast, as axe sees it. */
async function contrastFailures(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(o: unknown, c: unknown): Promise<{ violations: unknown[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] } });
    return (result.violations as { nodes: { target: string[]; failureSummary: string }[] }[]).flatMap((v) =>
      v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary.split('\n').slice(1, 2).join('')}`),
    );
  });
}

it('Home: one line on top, one thing to do, the menu as a rail on a tablet, and every width readable', async () => {
  const page = await signIn();

  // One main thing to do: while "Get it ready" is open, the header has no second "Switch answering on".
  await page.locator('#next-steps-title').waitFor();
  expect.soft(await page.locator('.home-head a, .home-head button').count()).toBe(0);
  const steps = page.locator('.next-steps ol > li');
  await expect.poll(() => steps.last().locator('strong').textContent()).toBe('Switch answering on');
  expect.soft(await page.locator('.home-screen .btn-primary').count()).toBe(1);

  // What is used less comes last, and closed.
  const order = await page.evaluate(() =>
    [...document.querySelectorAll('#main section.card[aria-labelledby]')].map((el) =>
      el.getAttribute('aria-labelledby'),
    ),
  );
  const tail = order.slice(-2);
  expect.soft(tail).toEqual(['what-it-does-title', 'install-card-title']);
  for (const id of tail)
    expect.soft(await page.locator(`section[aria-labelledby="${id}"] details`).getAttribute('open')).toBeNull();

  // Nothing waits on a new install: "Waiting for you" is one line, and what is left to set up is on the first screen.
  await page.getByRole('heading', { level: 2, name: 'Nothing waits for you' }).waitFor();
  expect.soft(await page.locator('.home-nothing svg, .home-nothing .empty').count()).toBe(0);
  for (const size of FIRST_SCREEN) {
    await page.setViewportSize(size);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(300);
    const where = `${size.width} x ${size.height}`;
    const seen = await page.evaluate(() => {
      // The bar at the bottom on a phone covers what is under it.
      const bar = document.querySelector('.shell > nav') as HTMLElement | null;
      const barTop = bar && getComputedStyle(bar).position === 'fixed' ? bar.getBoundingClientRect().top : innerHeight;
      const end = Math.min(innerHeight, barTop);
      const bottom = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().bottom ?? Infinity;
      return {
        end,
        title: bottom('#next-steps-title'),
        step: bottom('.next-steps ol > li[data-next="yes"] .btn'),
      };
    });
    expect.soft(seen.title, `"Get it ready" at ${where} is below the first screen`).toBeLessThanOrEqual(seen.end);
    expect.soft(seen.step, `its first open step at ${where} is below the first screen`).toBeLessThanOrEqual(seen.end);
    if (shots) await page.screenshot({ path: join(shots, `first-screen-${size.width}x${size.height}.png`) });
  }

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    const where = `${size.width} px`;
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect.soft(sideways, `Home at ${where} scrolls sideways`).toBeLessThanOrEqual(0);

    const layout = await page.locator('.shell').getAttribute('data-layout');
    if (size.width < 700) {
      expect.soft(layout, where).toBe('one-column');
      const top = await page.evaluate(() => {
        const bar = document.querySelector('.shell-top') as HTMLElement;
        const name = document.querySelector('.shell-top .shell-who') as HTMLElement;
        const line = Number.parseFloat(getComputedStyle(name).lineHeight);
        return { height: bar.getBoundingClientRect().height, name: name.getBoundingClientRect().height, line };
      });
      expect.soft(top.height, `top bar at ${where}`).toBeLessThanOrEqual(56);
      expect.soft(top.name, `the name at ${where} is one line`).toBeLessThanOrEqual(top.line + 1);
    } else if (size.width < 1024) {
      expect.soft(layout, where).toBe('rail');
      const rail = await page.evaluate(() => {
        const aside = document.querySelector('.shell > aside') as HTMLElement;
        const labels = [...aside.querySelectorAll('.nav a')].map((a) => {
          const label = a.querySelector('span:not(.badge):not(.sr-only)') as HTMLElement | null;
          const icon = a.querySelector('svg');
          const shown = label ? getComputedStyle(label).position !== 'absolute' : false;
          return { text: label?.textContent ?? '', shown, icon: !!icon };
        });
        return { width: aside.getBoundingClientRect().width, labels };
      });
      expect.soft(rail.width, `rail at ${where}`).toBeLessThanOrEqual(104);
      for (const one of rail.labels) {
        expect.soft(one.icon, one.text).toBe(true);
        expect.soft(one.shown, `${one.text} has its name under the icon`).toBe(true);
      }
    } else {
      expect.soft(layout, where).toBe('two-pane');
    }

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      expect.soft(await contrastFailures(page), `contrast at ${where}, ${colorScheme}`).toEqual([]);
      if (shots) {
        await page.screenshot({ path: join(shots, `home-${size.width}-${colorScheme}.png`) });
        await page.screenshot({ path: join(shots, `home-${size.width}-${colorScheme}-full.png`), fullPage: true });
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // On a phone the end of every page clears the bar at the bottom.
  await page.setViewportSize(SIZES[0]);
  for (const path of PAGES) {
    await go(page, path);
    const covered = await page.evaluate(async () => {
      // The page scrolls smoothly and keeps loading, so jump to the end until its height stops changing.
      let height = -1;
      for (let i = 0; i < 20 && height !== document.documentElement.scrollHeight; i += 1) {
        height = document.documentElement.scrollHeight;
        window.scrollTo({ top: height, behavior: 'instant' });
        await new Promise((done) => setTimeout(done, 250));
      }
      const bar = document.querySelector('.shell > nav') as HTMLElement;
      const top = bar.getBoundingClientRect().top;
      const main = document.getElementById('main') as HTMLElement;
      let last: Element | null = null;
      for (const el of main.querySelectorAll('*')) {
        const box = el.getBoundingClientRect();
        // checkVisibility() leaves out what a closed <details> holds, which still has a box.
        if (box.height > 0 && el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true }))
          if (!last || box.bottom >= last.getBoundingClientRect().bottom) last = el;
      }
      const bottom = last?.getBoundingClientRect().bottom ?? 0;
      return { bottom, top, what: last ? `${last.tagName}.${last.className}` : '' };
    });
    expect
      .soft(covered.bottom, `${path}: ${covered.what} ends under the bottom bar`)
      .toBeLessThanOrEqual(covered.top + 0.5);
    if (shots) await page.screenshot({ path: join(shots, `end-${path.slice(1)}-390-light.png`) });
  }
});
