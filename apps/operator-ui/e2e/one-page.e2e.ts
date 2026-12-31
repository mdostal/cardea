// Several companies at one address (s51), in a real browser against a stand-in for the door.
//
// PANT-4907: two companies are open side by side in one browser, each with a receptionist of the same short name. No
// call of one leaves the path of its own company, and no stored name, lock or window of one is the other's. The same
// page at `/ui/`, as an install serves it, asks and stores as it always did.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { exampleCompanies, type FakeDoor, startFakeDoor } from './fake-door.js';

let browser: Browser;
let door: FakeDoor | undefined;
beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
});
afterEach(async () => {
  await door?.close();
  door = undefined;
});
afterAll(() => browser?.close());

const [STUDIO, GARDEN] = exampleCompanies() as [
  ReturnType<typeof exampleCompanies>[number],
  ReturnType<typeof exampleCompanies>[number],
];
const SCREENS = [
  '/home',
  '/calls',
  '/meetings',
  '/insights',
  '/roles',
  '/knowledge',
  '/settings',
  '/start/company',
  '/live',
];

/** A browser that is signed in at the door already. */
async function signedIn(at: FakeDoor, width = 1280): Promise<BrowserContext> {
  const token = 'door_test_0123456789';
  at.tokens.set(token, 'dev_0123456789abcdef');
  const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
  await context.addInitScript(
    ([name, record]) => localStorage.setItem(name as string, record as string),
    [
      'cardea.door.session',
      JSON.stringify({
        token,
        id: 'dev_0123456789abcdef',
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ],
  );
  return context;
}

/** What a page asks of the service, without the page's own files. */
function watch(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/\/(api|health|door)(\/|$)/.test(pathname)) asked.push(pathname);
  });
  return asked;
}

const names = (page: Page) => page.evaluate(() => Object.keys(localStorage).sort());

/** Opens the app, then walks its screens inside it, so everything one page load keeps is there. */
async function walk(page: Page, base: string) {
  for (const screen of SCREENS) {
    await page.goto(`${base}${screen}`);
    await page.locator('#main h1').first().waitFor();
  }
}

it('PANT-4907 keeps two companies at one address apart', async () => {
  door = await startFakeDoor(exampleCompanies());
  const context = await signedIn(door);
  const pages = [];
  for (const company of [STUDIO, GARDEN]) {
    const page = await context.newPage();
    const asked = watch(page);
    const base = `${door.url}/ui/c/${company.tag}`;
    await walk(page, base);
    // Chooses the second receptionist, so there is a choice of its own to keep.
    await page.goto(`${base}/calls?who=${company.receptionists[1]?.[0]}`);
    await page.locator('#main h1').first().waitFor();
    pages.push({ page, asked, base, company });
  }
  for (const { page, asked, base, company } of pages) {
    const path = new URL(base).pathname;
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((one) => !one.startsWith(`${path}/`))).toEqual([]);
    await page.goto(`${base}/home`);
    const own = company === STUDIO ? ['Marigold', 'Juniper'] : ['Juniper', 'Marigold'];
    await page
      .getByText(own[0] as string)
      .first()
      .waitFor();
    expect(await page.locator('body').innerText()).not.toContain(own[1]);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  }
  const first = pages[0]?.page as Page;
  // Every stored name is the sign-in of all, or ends with the company it belongs to; both companies have the same ones.
  const kept = await names(first);
  const of = (tag: string) => kept.filter((name) => name.endsWith(`@${tag}`)).map((name) => name.split('@')[0]);
  expect(kept.filter((name) => !/@[a-z0-9]{12}$/.test(name))).toEqual(['cardea.door.session']);
  expect(of(STUDIO.tag)).toEqual(of(GARDEN.tag));
  expect(of(STUDIO.tag)).toEqual(
    expect.arrayContaining(['cardea-receptionist', 'cardea.scope', 'cardea-first-five-place']),
  );
  const chosen = await first.evaluate(
    (tags) => tags.map((tag) => localStorage.getItem(`cardea-receptionist@${tag}`)),
    [STUDIO.tag, GARDEN.tag],
  );
  expect(chosen).toEqual(['studio-sales', 'garden-team']);

  // Each company has a tab of its own that keeps the alerts, and a live window of its own.
  const locks = await first.evaluate(async () => (await navigator.locks.query()).held?.map((one) => one.name));
  expect(locks?.sort()).toEqual([STUDIO.tag, GARDEN.tag].map((tag) => `cardea:alerts-keeper@${tag}`).sort());
  const windows = [];
  for (const { page } of pages) {
    const opened = page.waitForEvent('popup');
    await page.locator('details.account > summary').click();
    await page.getByRole('button', { name: 'Pop out the live view' }).click();
    windows.push(await opened);
  }
  expect(windows.map((one) => new URL(one.url()).pathname)).toEqual(
    [STUDIO, GARDEN].map(({ tag }) => `/ui/c/${tag}/live`),
  );

  // No notification is offered, and the page says where they come from.
  await first.goto(`${door.url}/ui/c/${STUDIO.tag}/install`);
  await first.getByText("Notifications still come from each company's own app.").waitFor();
  await context.close();
});

it('PANT-4907 asks and stores at /ui/ as it always did', async () => {
  door = await startFakeDoor(exampleCompanies(), { install: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  // An install's sign-in from before this version.
  await context.addInitScript(() =>
    localStorage.setItem(
      'cardea.ui.session',
      JSON.stringify({ token: 'tok_before', id: 'ui_0123456789abcdef', expires_at: '2099-01-01T00:00:00.000Z' }),
    ),
  );
  const page = await context.newPage();
  const asked = watch(page);
  await walk(page, `${door.url}/ui`);
  await page.goto(`${door.url}/ui/calls?who=studio-sales`);
  await page.locator('#main h1').first().waitFor();
  expect(asked.filter((one) => one !== '/health' && !one.startsWith('/api/'))).toEqual([]);
  const kept = await names(page);
  expect(kept.filter((name) => name.includes('@') || name.includes('door'))).toEqual([]);
  expect(kept).toEqual(
    expect.arrayContaining(['cardea.ui.session', 'cardea-receptionist', 'cardea.scope', 'cardea-first-five-place']),
  );
  expect(await page.evaluate(async () => (await navigator.locks.query()).held?.map((one) => one.name))).toEqual([
    'cardea:alerts-keeper',
  ]);
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((one) => one.scope)))
    .toEqual([`${door.url}/ui/`]);
  expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/ui/manifest.webmanifest');
  await context.close();
});
