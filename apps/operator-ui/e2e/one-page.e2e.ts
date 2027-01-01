// Several companies at one address (s51), in a real browser against a stand-in for the door.
//
// PANT-4907: two companies are open side by side in one browser, each with a receptionist of the same short name. No
// call of one leaves the path of its own company, and no stored name, lock or window of one is the other's. The same
// page at `/ui/`, as an install serves it, asks and stores as it always did.
//
// PANT-4910: the companies in one drop-down. A press loads the same part of the other one without a code, Back returns,
// one that stops says so and goes on by itself, and a device is removed once for all. At 1440 and 390 px, light and
// dark, axe finds nothing and nothing scrolls sideways. CARDEA_UI_SHOTS=<folder> keeps a picture of each.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { DOOR_CODE, exampleCompanies, type FakeDoor, startFakeDoor } from './fake-door.js';

const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;
const SHOTS = process.env.CARDEA_UI_SHOTS;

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
  if (!at.devices.some(({ id }) => id === 'dev_0123456789abcdef')) {
    const now = new Date().toISOString();
    at.devices.unshift({
      id: 'dev_0123456789abcdef',
      label: 'Example laptop',
      created_at: now,
      last_used_at: now,
      owed: [],
    });
  }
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
    // Only the names of the companies are asked of the address itself.
    expect([...new Set(asked.filter((one) => !one.startsWith(`${path}/`)))]).toEqual(['/door/v1/companies']);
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
  // Every stored name is the sign-in of all and the company used last, or ends with the company it belongs to; both companies have the same ones.
  const kept = await names(first);
  const of = (tag: string) => kept.filter((name) => name.endsWith(`@${tag}`)).map((name) => name.split('@')[0]);
  expect(kept.filter((name) => !/@[a-z0-9]{12}$/.test(name))).toEqual(['cardea.door.last', 'cardea.door.session']);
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
  // Some are kept once the receptionists were read, a moment after the title shows.
  await expect
    .poll(() => names(page))
    .toEqual(
      expect.arrayContaining(['cardea.ui.session', 'cardea-receptionist', 'cardea.scope', 'cardea-first-five-place']),
    );
  expect((await names(page)).filter((name) => name.includes('@') || name.includes('door'))).toEqual([]);
  expect(await page.evaluate(async () => (await navigator.locks.query()).held?.map((one) => one.name))).toEqual([
    'cardea:alerts-keeper',
  ]);
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((one) => one.scope)))
    .toEqual([`${door.url}/ui/`]);
  expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/ui/manifest.webmanifest');
  await context.close();
});

const row = (page: Page, tag: string) => page.locator(`dialog [data-company="${tag}"]`);
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name, level: 1 });
const PHONE = 'dev_fedcba9876543210';

it('PANT-4910 changes the company in the same window, without a code, and Back returns', async () => {
  door = await startFakeDoor(exampleCompanies());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${door.url}/ui/`);
  await page.getByLabel('Pairing code').fill(DOOR_CODE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`**/ui/c/${STUDIO.tag}/home`);
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/knowledge`);
  await page.getByText('Marigold').first().waitFor();
  await page.evaluate(() => Object.assign(window, { sameLoad: true }));

  // By keyboard alone: open, arrive at the row, choose.
  await page.locator('.who-open').focus();
  await page.keyboard.press('Enter');
  await row(page, GARDEN.tag).waitFor();
  for (let i = 0; i < 12; i++) {
    if (await row(page, GARDEN.tag).evaluate((one) => one === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/ui/c/${GARDEN.tag}/knowledge`);
  await page.getByText('Juniper').first().waitFor();
  // A new load, so nothing of the first company is in memory; and nothing of it is on the page.
  expect(await page.evaluate(() => 'sameLoad' in window)).toBe(false);
  expect(await page.locator('body').innerText()).not.toContain('Marigold');
  expect(await page.evaluate(() => localStorage.getItem('cardea.door.last'))).toBe(GARDEN.tag);
  expect(door.asked.filter(({ path }) => path === '/door/v1/session')).toHaveLength(1);

  await page.goBack();
  await page.waitForURL(`**/ui/c/${STUDIO.tag}/knowledge`);
  await page.getByText('Marigold').first().waitFor();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('cardea.door.last'))).toBe(STUDIO.tag);

  // Half-written words: asked first, and Stay keeps them.
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/devices`);
  await page.getByRole('button', { name: 'Rename Example phone' }).click();
  await page.getByLabel('New name for Example phone').fill('Half a na');
  await page.locator('.who-open').click();
  await row(page, GARDEN.tag).click();
  await page.getByRole('group', { name: 'Change to Example Garden?' }).waitFor();
  expect(new URL(page.url()).pathname).toContain(STUDIO.tag);
  await page.getByRole('button', { name: 'Stay here' }).click();
  await page.keyboard.press('Escape');
  expect(await page.getByLabel('New name for Example phone').inputValue()).toBe('Half a na');

  // Signing out is for all of them (with half-written words still open, it asks first).
  await page.locator('details.account > summary').click();
  await page.getByRole('button', { name: 'Sign out of all companies' }).click();
  const askSignOut = page.getByRole('group', { name: 'Sign out of all companies?' });
  await askSignOut.waitFor();
  await askSignOut.getByRole('button', { name: 'Sign out of all companies' }).click();
  await heading(page, 'Sign in').waitFor();
  expect(door.tokens.size).toBe(0);
  await context.close();
});

it('PANT-4910 says that a company stopped, lets the others work and goes on by itself', async () => {
  door = await startFakeDoor(exampleCompanies());
  const context = await signedIn(door);
  const page = await context.newPage();
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/calls`);
  await page.getByText('Marigold').first().waitFor();
  const studio = door.companies[0] as (typeof door.companies)[number];
  studio.state = 'down';
  // The next thing the page asks its company is answered by the address.
  await page.locator('.who-open').click();
  await heading(page, 'Example Studio is not running').waitFor();

  const other = await context.newPage();
  await other.goto(`${door.url}/ui/c/${GARDEN.tag}/calls`);
  await other.getByText('Juniper').first().waitFor();
  await other.locator('.who-open').click();
  await expect.poll(() => row(other, STUDIO.tag).innerText()).toContain('Not running');
  // Its own page can be opened, and says the same.
  await row(other, STUDIO.tag).click();
  await other.waitForURL(`**/ui/c/${STUDIO.tag}/calls`);
  await heading(other, 'Example Studio is not running').waitFor();

  studio.state = 'starting';
  await heading(page, 'Example Studio is starting again').waitFor();
  studio.state = 'up';
  for (const one of [page, other]) {
    await expect.poll(() => heading(one, /is (not running|starting)/).count()).toBe(0);
    await one.getByText('Marigold').first().waitFor();
  }
  await context.close();
});

it('PANT-4910 removes a device from every company at once, and tells the one that was down later', async () => {
  door = await startFakeDoor(exampleCompanies());
  const context = await signedIn(door);
  const phone = await signedIn(door, 390);
  // The second browser is the phone of the list.
  door.tokens.set('door_phone_0123456789', PHONE);
  await phone.addInitScript(() => {
    const kept = JSON.parse(localStorage.getItem('cardea.door.session') ?? '{}');
    localStorage.setItem('cardea.door.session', JSON.stringify({ ...kept, token: 'door_phone_0123456789' }));
  });
  const page = await context.newPage();
  const there = await phone.newPage();
  await Promise.all([
    page.goto(`${door.url}/ui/c/${STUDIO.tag}/devices`),
    there.goto(`${door.url}/ui/c/${GARDEN.tag}/calls`),
  ]);
  await there.getByText('Juniper').first().waitFor();
  const bakery = door.companies[2] as (typeof door.companies)[number];
  bakery.state = 'down';
  await page.getByRole('button', { name: 'Remove Example phone' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(/Example phone is removed\. Example Bakery is not running and will be told/).waitFor();
  expect([...door.tokens.values()]).not.toContain(PHONE);
  await there.locator('.who-open').click();
  await heading(there, 'Sign in').waitFor();

  bakery.state = 'up';
  await expect.poll(() => page.getByRole('listitem', { name: 'Example phone' }).count()).toBe(0);
  await Promise.all([context.close(), phone.close()]);
});

it('PANT-4910 has no menu of companies with one company', async () => {
  door = await startFakeDoor(exampleCompanies().slice(0, 1));
  const context = await signedIn(door);
  const page = await context.newPage();
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/calls`);
  await page.getByText('Marigold').first().waitFor();
  await page.locator('.who-open').click();
  await page.locator('dialog.chooser').waitFor();
  expect(await page.locator('[data-company]').count()).toBe(0);
  await context.close();
});

/** Everything axe finds, and whether the page scrolls sideways, in both colours; a picture of each when asked for. */
async function look(page: Page, name: string) {
  await page.addScriptTag({ content: axeSource }).catch(() => page.evaluate(axeSource));
  const size = (page.viewportSize()?.width ?? 0) < 600 ? 'phone' : 'desktop';
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    const found = await page.evaluate(async () => {
      const axe = (window as unknown as { axe: { run(o: unknown): Promise<{ violations: unknown[] }> } }).axe;
      const { violations } = await axe.run(document);
      return (violations as { id: string; nodes: { target: string[]; failureSummary: string }[] }[]).flatMap((v) =>
        v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}: ${n.failureSummary}`),
      );
    });
    expect.soft(found, `${name}, ${size}, ${colorScheme}`).toEqual([]);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${size}-${colorScheme}.png`) });
  }
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect.soft(sideways, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
}

it.each([1440, 390])('PANT-4910 is readable at %i px, light and dark', async (width) => {
  door = await startFakeDoor(exampleCompanies());
  const context = await signedIn(door, width);
  const page = await context.newPage();
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/calls`);
  await page.getByText('Marigold').first().waitFor();
  await page.locator('.who-open').waitFor();
  await look(page, '1-closed');
  await page.locator('.who-open').click();
  await row(page, GARDEN.tag).waitFor();
  await look(page, '2-open');
  const garden = door.companies[1] as (typeof door.companies)[number];
  garden.state = 'down';
  await expect.poll(() => row(page, GARDEN.tag).innerText()).toContain('Not running');
  await look(page, '3-open-one-not-running');
  await row(page, GARDEN.tag).click();
  await heading(page, 'Example Garden is not running').waitFor();
  await look(page, '4-page-of-one-not-running');
  await page.goto(`${door.url}/ui/c/${STUDIO.tag}/devices`);
  await page.getByRole('listitem', { name: 'Example phone' }).waitFor();
  await look(page, '5-devices');
  await page.getByRole('button', { name: 'Rename Example phone' }).click();
  await page.getByLabel('New name for Example phone').fill('Half a na');
  await page.locator('.who-open').click();
  await row(page, 't1h7n3s9y2gj').click();
  await page.getByRole('button', { name: 'Stay here' }).waitFor();
  await look(page, '6-asks-first');
  await context.close();
});
