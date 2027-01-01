// The website as a visitor sees it on GitHub Pages (s31-site, PANT-3697), run by `npm run ui:e2e:site` (plain Node,
// which strips the types). It builds the demo, builds the site with scripts/site-build into a temporary folder and
// serves it under /cardea/ with no response headers but the type, as Pages does. Then, in headless Chromium:
//
// - at 390 x 844 and 1440 x 900, light and dark: the first screen says what Cardea does and shows Install and
//   "Try it in your browser" without scrolling, nothing scrolls sideways, and axe finds no contrast fault;
// - a Mac sees the Mac card first, Linux and Windows the line card first; Copy puts the exact line on the clipboard;
// - every link on the page that stays on the site leads somewhere (no dead end);
// - Try it opens the demo from the subfolder, which says it is a demo, with no page error;
// - the page and the demo break no rule of their content policy, ask nothing of another host and set no cookie;
// - under reduced motion nothing on the page or in the demo moves by itself;
// - the face (PANT-3713) answers its four buttons, moves while speaking and stays still under reduced motion, and
//   its 3D part is fetched from the site only once asked for (drawn, or the picture stays with a plain message).
//
// Without an installed Chromium it prints `skipped: no browser installed` and exits 0 (77 under scripts/verify).
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves `site-<width>-<light|dark>.png`.
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { buildSite, INSTALL_STEPS } from '../../../scripts/site-build.mjs';

const UI_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(UI_ROOT, '..', '..');
const BASE = '/cardea/';
const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;
const AGENTS = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
} as const;
// The page reads navigator.platform too. A user agent alone leaves the real one there, so on a Mac every visitor was a Mac.
const PLATFORMS = { mac: 'MacIntel', linux: 'Linux x86_64', windows: 'Win32' } as const;
const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;
const shots = process.env.CARDEA_UI_E2E_SHOTS;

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

async function buildWith(config: string, folder: string): Promise<string> {
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root: UI_ROOT,
      configFile: join(UI_ROOT, config),
      mode: 'production',
      logLevel: 'warn',
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
  return join(UI_ROOT, folder);
}

/** The maker's other tools: the only links that leave for another site besides the repository. */
const MAKER_LINKS = ['https://github.com/mdostal', 'https://flayr.social'];

/** The heights of the face's three mouth bars, as drawn now. */
const barHeights = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('[data-bar]')].map((bar) => bar.getAttribute('height')).join(','));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.vrm': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
};

/** Serves `folder` under /cardea/ the way GitHub Pages does: a folder's index.html, a slash added, no other header. */
function serve(folder: string): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname);
    if (!path.startsWith(BASE)) {
      response.writeHead(404).end();
      return;
    }
    let file = normalize(join(folder, path.slice(BASE.length)));
    if (file !== folder && !file.startsWith(folder + sep)) {
      response.writeHead(404).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) {
      if (!path.endsWith('/')) {
        response.writeHead(301, { Location: `${path}/` }).end();
        return;
      }
      file = join(file, 'index.html');
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

/** Records what would break a criterion: a page error, a policy refusal, a request to another host. */
function watch(page: Page, origin: string, problems: string[], where: string): void {
  page.on('pageerror', (error) => problems.push(`${where}: page error: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || /Content Security Policy|Refused to/i.test(message.text()))
      problems.push(`${where}: console ${message.type()}: ${message.text()}`);
  });
  page.on('request', (request) => {
    const at = new URL(request.url());
    if (at.origin !== origin && !['data:', 'blob:'].includes(at.protocol))
      problems.push(`${where}: request to another host: ${at.origin}`);
  });
}

async function contrastFailures(page: Page): Promise<string[]> {
  // Evaluated through the browser's own channel, which the page's content policy does not govern.
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(o: unknown, c: unknown): Promise<{ violations: unknown[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] } });
    return (result.violations as { nodes: { target: string[]; failureSummary: string }[] }[]).flatMap((v) =>
      v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary.split('\n').slice(1, 2).join('')}`),
    );
  });
}

/** True when the whole element is inside the first screen. */
async function onFirstScreen(page: Page, selector: string, height: number): Promise<boolean> {
  const box = await page.locator(selector).first().boundingBox();
  return box !== null && box.y >= 0 && box.y + box.height <= height;
}

async function newContext(
  browser: Browser,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
}

const browser = await launch();
if (browser === null) {
  console.log('skipped: no browser installed');
  if (process.env.CARDEA_VERIFY_STEP) process.exitCode = 77;
  process.exit();
}
const out = mkdtempSync(join(tmpdir(), 'cardea-site-e2e-'));
const folder = join(out, 'site');
buildSite({
  root: REPO,
  out: folder,
  demo: await buildWith('vite.demo.config.ts', 'dist-demo'),
  face: await buildWith('vite.site-face.config.ts', 'dist-site-face'),
  version: '0.1.0',
});
const { server, origin } = await serve(folder);
const home = `${origin}${BASE}`;
const problems: string[] = [];
const done: string[] = [];
let failure: unknown = null;
try {
  // First screen, sideways scrolling and contrast, at both widths in both schemes.
  for (const size of SIZES) {
    for (const scheme of ['light', 'dark'] as const) {
      const where = `${size.width} ${scheme}`;
      const context = await newContext(browser, { viewport: size, colorScheme: scheme, userAgent: AGENTS.mac });
      const page = await context.newPage();
      watch(page, origin, problems, where);
      await page.goto(home);
      const lead = (await page.locator('.hero .lead').textContent()) ?? '';
      if (!/answers your phone/i.test(lead)) fail(`${where}: the first screen does not say what Cardea does`);
      for (const selector of ['.hero h1', '.hero .lead', '.hero a[href="#install"]', '.hero a[href="demo/"]'])
        if (!(await onFirstScreen(page, selector, size.height)))
          fail(`${where}: ${selector} is not on the first screen`);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (sideways > 0) fail(`${where}: the page scrolls sideways by ${sideways} px`);
      const contrast = await contrastFailures(page);
      if (contrast.length > 0) fail(`${where}: contrast faults:\n${contrast.join('\n')}`);
      if (shots) await page.screenshot({ path: join(shots, `site-${size.width}-${scheme}.png`), fullPage: true });
      await context.close();
    }
  }
  done.push('first screen, no sideways scroll and contrast at 390 and 1440, light and dark');

  // The card for the visitor's computer comes first; the Mac button names the release's app.
  for (const [os, agent] of Object.entries(AGENTS)) {
    const context = await newContext(browser, { userAgent: agent });
    await context.addInitScript(
      (platform) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform });
      },
      PLATFORMS[os as keyof typeof PLATFORMS],
    );
    const page = await context.newPage();
    watch(page, origin, problems, os);
    await page.goto(home);
    const first = await page.evaluate(() => {
      const cards = [...document.querySelectorAll<HTMLElement>('.install-card')];
      cards.sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.offsetLeft - b.offsetLeft,
      );
      return cards[0]?.dataset.os ?? '';
    });
    if (!first.split(' ').includes(os)) fail(`${os}: the first install card is for ${first}`);
    if (os === 'mac') {
      const href = await page.getByRole('link', { name: 'Download for Mac' }).getAttribute('href');
      if (!href?.endsWith('/releases/download/v0.1.0/Install-Cardea-0.1.0.zip')) fail(`mac: the app link is ${href}`);
    }
    await context.close();
  }
  {
    const context = await newContext(browser, { userAgent: AGENTS.linux });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const page = await context.newPage();
    watch(page, origin, problems, 'copy');
    await page.goto(home);
    await page.getByRole('button', { name: 'Copy' }).click();
    await page.getByText('Copied.').waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    if (copied !== INSTALL_STEPS) fail(`copy: the clipboard holds ${JSON.stringify(copied)}`);
    if (!/Windows.*Ubuntu.*Microsoft Store/s.test((await page.locator('#install').textContent()) ?? ''))
      fail('install: what Windows needs first is missing');
    await context.close();
  }
  done.push('Mac, Linux and Windows cards, the app link and Copy');

  // No dead end: every link that stays on the site leads to a page, a file or a part of the page.
  {
    const context = await newContext(browser);
    const page = await context.newPage();
    await page.goto(home);
    const links = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.getAttribute('href') ?? ''),
    );
    for (const href of links) {
      if (/^https:\/\/github\.com\/mdostal\/cardea(\/|$)/.test(href) || MAKER_LINKS.includes(href)) continue;
      if (href.startsWith('#')) {
        if ((await page.locator(href).count()) !== 1) fail(`dead end: ${href} names no part of the page`);
        continue;
      }
      const target = new URL(href, home);
      if (target.origin !== origin) fail(`a link leaves for another site: ${href}`);
      const response = await context.request.get(target.href);
      if (!response.ok()) fail(`dead end: ${href} answers ${response.status()}`);
    }
    for (const href of MAKER_LINKS) {
      const link = page.locator(`#maker a[href="${href}"]`);
      if ((await link.count()) !== 1 || (await link.getAttribute('target')) !== null)
        fail(`maker: ${href} is not one plain link in its section`);
    }
    await context.close();
    done.push(`${links.length} links lead somewhere`);
  }

  // The face: a picture first, four buttons, moving while speaking, 3D fetched only once asked for.
  {
    const context = await newContext(browser);
    const page = await context.newPage();
    watch(page, origin, problems, 'face');
    const fetched: string[] = [];
    page.on('request', (request) => fetched.push(new URL(request.url()).pathname));
    await page.goto(home);
    await page.waitForLoadState('load');
    if (!fetched.some((path) => path.endsWith('/face/face.js'))) fail('face: face.js was not loaded');
    if (fetched.some((path) => /face-three/.test(path))) fail('face: the 3D part loaded before it was asked for');
    const face = page.locator('[data-face]');
    for (const name of ['Listening', 'Thinking', 'Speaking', 'Pleased']) {
      const button = face.getByRole('button', { name, exact: true });
      await button.click();
      if ((await button.getAttribute('aria-pressed')) !== 'true') fail(`face: ${name} is not shown as pressed`);
      if ((await face.getAttribute('data-face-state')) !== name.toLowerCase())
        fail(`face: ${name} did not change the face`);
    }
    await face.getByRole('button', { name: 'Pleased', exact: true }).click();
    if ((await face.getAttribute('data-face-state')) !== 'idle') fail('face: pressing Pleased again did not rest');
    await face.getByRole('button', { name: 'Speaking', exact: true }).click();
    const seen = new Set<string>();
    for (let i = 0; i < 8; i++) {
      seen.add(await barHeights(page));
      await page.waitForTimeout(120);
    }
    if (seen.size < 2) fail('face: the mouth does not move while speaking');
    const toggle = face.locator('[data-face-3d]');
    let threeD = 'no 3D button (no WebGL)';
    if (await toggle.isVisible()) {
      await toggle.click();
      const status = face.locator('[data-face-status]');
      await page.waitForFunction(
        () =>
          /Showing the face in 3D|could not draw/.test(document.querySelector('[data-face-status]')?.textContent ?? ''),
        undefined,
        { timeout: 20_000 },
      );
      const said = (await status.textContent()) ?? '';
      if (!fetched.some((path) => /\/face\/face-three-[\w-]+\.js$/.test(path)))
        fail('face: 3D came from nowhere on the site');
      if (/Showing the face in 3D/.test(said)) {
        if (!(await face.locator('[data-face-stage] canvas').isVisible())) fail('face: 3D said shown but no canvas');
        if ((await toggle.textContent()) !== 'Show in 2D') fail('face: the 3D button does not offer 2D back');
        await toggle.click();
        if (!(await face.locator('[data-face-picture]').isVisible())) fail('face: 2D did not come back');
        threeD = '3D drawn and back to 2D';
      } else {
        if (!(await face.locator('[data-face-picture]').isVisible())) fail('face: the picture went with the 3D');
        threeD = `3D refused by this browser, picture kept ("${said}")`;
      }
    }
    if (shots) await face.screenshot({ path: join(shots, 'site-face.png') });
    await context.close();
    done.push(`face: four buttons, mouth moves while speaking, 3D only when asked (${threeD})`);
  }

  // Try it: the demo from the subfolder says it is a demo; no cookie anywhere; under reduced motion nothing moves.
  {
    const context = await newContext(browser, { reducedMotion: 'reduce' });
    const page = await context.newPage();
    watch(page, origin, problems, 'demo');
    await page.goto(home);
    await page.waitForLoadState('load');
    const moving = await page.evaluate(() => document.getAnimations().length);
    if (moving > 0) fail(`page: ${moving} animation(s) under reduced motion`);
    await page.locator('[data-face]').getByRole('button', { name: 'Speaking', exact: true }).click();
    const first = await barHeights(page);
    await page.waitForTimeout(600);
    if ((await barHeights(page)) !== first) fail('face: the mouth moves by itself under reduced motion');
    await page.locator('.hero').getByRole('link', { name: 'Try it in your browser' }).click();
    await page.waitForURL(`${home}demo/`);
    const banner = page.getByRole('complementary', { name: 'Demo' });
    await banner.getByText('Demo: example data and scripted replies').waitFor();
    await page.waitForLoadState('load');
    await page.waitForTimeout(1000);
    const demoMoving = await page.evaluate(
      () => document.getAnimations().filter((animation) => animation.playState === 'running').length,
    );
    if (demoMoving > 0) fail(`demo: ${demoMoving} animation(s) running under reduced motion`);
    const cookies = await context.cookies();
    if (cookies.length > 0) fail(`cookies set: ${cookies.map((cookie) => cookie.name).join(', ')}`);
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    if (!policy?.includes("default-src 'self'")) fail(`demo: content policy ${policy}`);
    await context.close();
  }
  done.push('the demo from demo/ says it is a demo, no cookie, nothing (the face included) moves under reduced motion');
  if (problems.length > 0) fail(problems.join('\n'));
  console.log(`ui:e2e:site: ${done.join('; ')}; no page error, policy refusal or request to another host`);
} catch (error) {
  failure = error;
} finally {
  await browser.close();
  server.close();
  rmSync(out, { recursive: true, force: true });
}
if (failure !== null) {
  console.error(
    `ui:e2e:site failed: ${failure instanceof Error ? (failure instanceof Failed ? failure.message : failure.stack) : String(failure)}`,
  );
  process.exit(1);
}
