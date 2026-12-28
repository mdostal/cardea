// The browser demo as a visitor uses it (PANT-3399), run by `npm run ui:e2e:demo` (plain Node, which
// strips the types). It builds the demo, runs `cardea demo` as a visitor would, and in headless
// Chromium opens on the example business already set up (PANT-3734), walks every menu entry and tab
// at 390 and 1440 wide, light and dark, then from the banner's "Try the setup" sets up a receptionist
// through every step on the real screens, tries it, and opens the example calls and messages. The demo must say it is a demo, stay on its script, keep to its own
// address and break no rule of the content security policy. Without an installed Chromium it prints
// `skipped: no browser installed` and exits 0, like `npm run ui:e2e`.
import { deepStrictEqual } from 'node:assert';
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { EXAMPLE, tryIt, walkSetup } from './setup-walk.ts';

const UI_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(UI_ROOT, '..', '..');

class Failed extends Error {}

function fail(message: string): never {
  throw new Failed(message);
}

async function launch(): Promise<Browser | null> {
  try {
    const executablePath = process.env.CARDEA_UI_E2E_CHROMIUM || undefined;
    return await chromium.launch({ headless: true, args: ['--disable-gpu'], executablePath });
  } catch (error) {
    if (error instanceof Error && /Executable doesn't exist|playwright[\w-]* install/i.test(error.message)) return null;
    throw error;
  }
}

/** Builds the demo where `cardea demo` serves it from, as `npm run build:demo` does. */
async function buildDemo(): Promise<void> {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root: UI_ROOT,
      configFile: join(UI_ROOT, 'vite.demo.config.ts'),
      mode: 'production',
      logLevel: 'warn',
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}

/** Runs `cardea demo` from the source and returns its address once it prints one. */
export function startDemo(): Promise<{ url: string; child: ChildProcess }> {
  const child = spawn(join(REPO, 'node_modules', '.bin', 'tsx'), ['apps/receptionist/src/cli/main.ts', 'demo'], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const url = /The Cardea demo is at (\S+)/.exec(out)?.[1];
      if (url) resolve({ url, child });
    });
    child.on('exit', (code) => reject(new Error(`cardea demo stopped (${code}): ${out}`)));
  });
}

const browser = await launch();
if (browser === null) {
  console.log('skipped: no browser installed');
  process.exit(0);
}
await buildDemo();
const { url, child } = await startDemo();
const problems: string[] = [];

/** What no demo page may show: the empty start, an error, or a retry (PANT-3734). */
const BROKEN = [/No receptionist selected/i, /could not/i, /went wrong/i, /try again/i, /failed to/i];

/** Every menu entry and every tab under it, as the menu links them at full width. */
async function menuPages(page: Page): Promise<string[]> {
  const hrefs = (selector: string) =>
    page.locator(selector).evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  const menu = await hrefs('nav[aria-label="Main"] a[href^="#/"]');
  const pages = new Set<string>();
  for (const entry of menu) {
    pages.add(entry);
    await page.goto(`${url}${entry}`);
    await page.getByRole('main').waitFor();
    await page.waitForTimeout(300);
    for (const tab of await hrefs('nav.section-tabs a[href^="#/"]')) pages.add(tab);
  }
  return [...pages];
}

/** Opens each page and fails on broken text, sideways scrolling, or a banner over the app. */
async function walkPages(page: Page, pages: readonly string[], where: string): Promise<void> {
  for (const path of pages) {
    await page.goto(`${url}${path}`);
    const main = page.getByRole('main');
    await main.waitFor();
    await page.waitForTimeout(900);
    const text = ((await main.textContent()) ?? '').replace(/\s+/g, ' ');
    if (text.length < 40) fail(`${where} ${path}: the page is empty`);
    for (const broken of BROKEN) if (broken.test(text)) fail(`${where} ${path} says ${broken}: ${text.slice(0, 300)}`);
    const layout = await page.evaluate(() => {
      const banner = document.querySelector('.demo-banner')?.getBoundingClientRect();
      const app = document.querySelector('.shell')?.getBoundingClientRect();
      return {
        wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        over: banner && app ? banner.bottom - app.top : 0,
        // The innermost elements that reach past the window's right edge, to name in a failure.
        out: [...document.querySelectorAll('body *')]
          .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
          .filter(
            (element) =>
              ![...element.children].some((child) => child.getBoundingClientRect().right > window.innerWidth + 0.5),
          )
          .slice(0, 4)
          .map(
            (element) =>
              `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} "${(element.textContent ?? '').trim().slice(0, 40)}"`,
          ),
      };
    });
    if (layout.wide > 0) fail(`${where} ${path}: scrolls sideways by ${layout.wide} px (${layout.out.join(', ')})`);
    if (layout.over > 0.5) fail(`${where} ${path}: the banner covers ${layout.over} px of the app`);
  }
}

let failure: unknown = null;
try {
  const origin = new URL(url).origin;
  const watch = (page: Page) => {
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
      else if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
    });
    page.on('request', (request) => {
      const at = new URL(request.url());
      if (at.origin !== origin && at.protocol !== 'data:') problems.push(`off-origin request: ${at.origin}`);
    });
  };

  // A new visitor lands on Home with the example business, its recent calls and messages.
  const looks = [
    { width: 1440, colorScheme: 'light' },
    { width: 1440, colorScheme: 'dark' },
    { width: 390, colorScheme: 'light' },
    { width: 390, colorScheme: 'dark' },
  ] as const;
  let pages: string[] = [];
  for (const look of looks) {
    const context = await browser.newContext({
      viewport: { width: look.width, height: 844 },
      colorScheme: look.colorScheme,
    });
    const visit = await context.newPage();
    watch(visit);
    await visit.goto(url);
    await visit.getByRole('heading', { name: /is answering/ }).waitFor();
    if (!(await visit.url()).endsWith('#/home')) fail(`the demo opened on ${visit.url()}, not Home`);
    await visit
      .getByRole('main')
      .getByText(/conversations? today/)
      .first()
      .waitFor();
    if (pages.length === 0) pages = await menuPages(visit);
    await walkPages(visit, pages, `${look.width} ${look.colorScheme}`);
    const cookies = await context.cookies();
    if (cookies.length > 0) fail(`cookies set: ${cookies.map((cookie) => cookie.name).join(', ')}`);
    await context.close();
  }

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  watch(page);
  await page.goto(url);
  const banner = page.getByRole('complementary', { name: 'Demo' });
  await banner.getByText('Demo: example data and scripted replies').waitFor();
  // The banner's "Try the setup" opens the step-by-step setup at its first step, as from an empty start.
  await banner.getByRole('link', { name: 'Try the setup' }).click();
  const titles = await walkSetup(page);
  // The recording asks for the short name in a second identity turn. The browser fills it on the first.
  deepStrictEqual(titles, [
    'Who answers?',
    'What should they do?',
    'Who do they answer for?',
    'What may each one know?',
    'The AI model',
    'Choose the conversation model',
    'How should it think?',
    'Talk to it first?',
    'Call recording',
  ]);
  if ((await banner.textContent())?.includes('follows one set of choices')) fail('the walk left the script');
  const card = page.locator('article.call-card').first();
  const voice = card.getByRole('button', { name: 'Voice is off', exact: true });
  await voice.waitFor();
  if (!(await voice.isDisabled()) || (await card.getByRole('textbox').isVisible()))
    fail('expected voice off before choosing typing');
  const replies = await tryIt(page, ['I would like a quote for a new website', 'Thanks, bye']);
  if (!replies[0]?.includes(EXAMPLE.brand)) fail(`the opening line does not use the typed name: ${replies[0]}`);
  if (!replies.at(-1)?.includes('Goodbye')) fail(`the conversation did not end: ${replies.join(' | ')}`);

  await page.goto(`${url}#/live`);
  await page.getByRole('heading', { name: 'Quiet' }).waitFor();
  await page
    .getByRole('main')
    .getByText(/^Last call/)
    .waitFor();
  await page.goto(`${url}#/calls`);
  await page.getByRole('main').getByText('Put through to', { exact: false }).first().waitFor();
  await page.goto(`${url}#/messages`);
  await page.getByRole('main').getByText('Sam Example', { exact: false }).first().waitFor();
  await banner.waitFor();
  console.log(
    `ui:e2e:demo: opens on Home, ${pages.length} pages at 390 and 1440 wide, light and dark, no cookie; ${titles.length} steps, created ${EXAMPLE.brand}, ${replies.length} replies, live panel, calls and messages shown`,
  );
  if (problems.length > 0) fail(problems.join('\n'));
} catch (error) {
  failure = error;
  const shot = process.env.CARDEA_UI_E2E_SHOTS;
  if (shot)
    for (const page of browser.contexts().flatMap((context) => context.pages()))
      await page.screenshot({ path: join(shot, 'demo-failure.png'), fullPage: true });
} finally {
  await browser.close();
  child.kill();
}
if (failure !== null) {
  console.error(
    `ui:e2e:demo failed: ${failure instanceof Error ? (failure instanceof Failed ? failure.message : failure.stack) : String(failure)}`,
  );
  process.exit(1);
}
