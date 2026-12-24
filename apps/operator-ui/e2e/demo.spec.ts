// The browser demo as a visitor uses it (PANT-3399), run by `npm run ui:e2e:demo` (plain Node, which
// strips the types). It builds the demo, runs `cardea demo` as a visitor would, and in headless
// Chromium sets up a receptionist through every step on the real screens, tries it, and opens the
// example calls and messages. The demo must say it is a demo, stay on its script, keep to its own
// address and break no rule of the content security policy. Without an installed Chromium it prints
// `skipped: no browser installed` and exits 0, like `npm run ui:e2e`.
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright-core';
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
let failure: unknown = null;
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const origin = new URL(url).origin;
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text());
  });
  page.on('request', (request) => {
    const at = new URL(request.url());
    if (at.origin !== origin && at.protocol !== 'data:') problems.push(`off-origin request: ${at.origin}`);
  });

  await page.goto(url);
  const banner = page.getByRole('complementary', { name: 'Demo' });
  await banner.getByText('Demo: example data and scripted replies').waitFor();
  // A new visitor has no receptionist, so the app opens the setup wizard, as on a new install.
  const titles = await walkSetup(page);
  if (titles.length < 20) fail(`the walk took only ${titles.length} steps: ${titles.join(', ')}`);
  if ((await banner.textContent())?.includes('follows one set of choices')) fail('the walk left the script');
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
  await page.getByRole('main').getByText('forwarded, reached', { exact: false }).first().waitFor();
  await page.goto(`${url}#/messages`);
  await page.getByRole('main').getByText('Sam Example', { exact: false }).first().waitFor();
  await banner.waitFor();
  console.log(
    `ui:e2e:demo: ${titles.length} steps, created ${EXAMPLE.brand}, ${replies.length} replies, live panel, calls and messages shown`,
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
