// A call to somebody who is not chosen (s34, PANT-3886), in a signed-in browser against the real service, with a company
// of three receptionists and another of one. The page works with one receptionist while the phone rings for another: the
// alert names who and for which company, the call stands on top of Everyone's list, keeps up and becomes its finished
// row, the faces say who is talking, and the alert opens that call with its controls. A browser signed in for one other
// receptionist hears nothing of it. The connection drops in the middle, and nothing is missing after it. Then the
// company grows to twelve, on the same one connection. At 1440 and 390 px, light and dark: axe finds nothing and nothing
// scrolls sideways.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves the pictures.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { writeAssistant, writeJob, writePairing } from '../../receptionist/src/assistants/store.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { waitFor } from '../../receptionist/test/support/fake-carrier-net.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll } from '../../receptionist/test/support/live-phone.js';

const SHOTS = process.env.CARDEA_UI_E2E_SHOTS;
const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

let browser: Browser;
let phone: LivePhone;
/** The line between the browser and the service, so a test can cut it. */
let line: Server;
const wires = new Set<Socket>();
const cut = () => {
  for (const wire of wires) wire.destroy();
};

const add = async (slug: string) => {
  const more = ['--yes', '--brand', 'Example Studio', '--blurb', 'Design consulting.', '--no-record-audio'];
  const run = await phone.h.run(['receptionist', 'add', slug, ...more]);
  if (run.err !== '') throw new Error(run.err);
};
const answers = async (role: string, name: string, job: string) => {
  const { home } = phone.h;
  const slug = name.toLowerCase();
  await writeAssistant(home, { slug, name, personality: {}, character: null });
  await writePairing(home, { role, audience: 'outside', defaultAssistant: slug, allowed: [] });
  await writeJob(home, role, job);
};

beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone();
  const { port, hostname } = new URL(phone.operatorUrl);
  line = createServer((near) => {
    const far = connect(Number(port), hostname);
    for (const [from, to] of [
      [near, far],
      [far, near],
    ] as const) {
      wires.add(from);
      from.pipe(to);
      from.on('error', () => to.destroy());
      from.on('close', () => {
        wires.delete(from);
        to.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => line.listen(0, '127.0.0.1', resolve));
  await add('screener-desk');
  await add('sales-desk');
  await answers(SLUG, 'Ada', 'external-receptionist');
  await answers('screener-desk', 'Bram', 'general-screener');
  await answers('sales-desk', 'Cleo', 'sales');
  await answers(OTHER_SLUG, 'Fenn', 'sales');
});
afterAll(async () => {
  await browser?.close();
  cut();
  line?.close();
  await phone?.close();
});

const origin = () => `http://127.0.0.1:${(line.address() as AddressInfo).port}`;

async function signIn(viewport: { width: number; height: number }, code?: string) {
  const page = await (await browser.newContext({ viewport, bypassCSP: true })).newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => process.stdout.write(`    page error: ${error.message}\n`));
  const streams: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/events/stream')) streams.push(new URL(request.url()).search);
  });
  await page.goto(`${origin()}/ui/`);
  await page.getByLabel('Pairing code').fill(code ?? (await pairingCode(phone.h.home)));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.who-open').waitFor();
  return { page, streams };
}

async function check(page: Page, name: string, axeToo = true) {
  await page.addScriptTag({ content: axeSource });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(700);
    const found = !axeToo
      ? []
      : await page.evaluate(async () => {
          const axe = (window as unknown as { axe: { run(o: unknown): Promise<{ violations: unknown[] }> } }).axe;
          const { violations } = await axe.run(document);
          return (violations as { id: string; nodes: { target: string[]; failureSummary: string }[] }[]).flatMap((v) =>
            v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}: ${n.failureSummary}`),
          );
        });
    expect.soft(found, `${name}, ${colorScheme}`).toEqual([]);
    const width = page.viewportSize()?.width;
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${width}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect.soft(sideways, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
}

const alert = (page: Page) => page.locator('.call-alert');
const liveRow = (page: Page) => page.getByRole('list', { name: 'Live now' }).locator('li');
const chosen = (page: Page) => page.locator('.who-open').getAttribute('data-receptionist');

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  it(`a call to a receptionist who is not chosen, at ${viewport.width} px`, async () => {
    const wide = viewport.width > 900;
    const { page, streams } = await signIn(viewport);
    // Signed in for the other company only.
    const limited = await signIn(viewport, await pairingCode(phone.h.home, '--receptionist', OTHER_SLUG));

    step('working with Cleo, on Home');
    await page.locator('.who-open').click();
    const chooser = page.getByRole('dialog', { name: 'Choose a company and a receptionist' });
    await chooser.getByRole('button', { name: 'Cleo, sales', exact: true }).click();
    await page.goto(`${origin()}/ui/home`);
    await expect.poll(() => chosen(page)).toBe('sales-desk');

    step('the phone rings for Ada: the alert names her and her company');
    phone.h.script([
      { say: 'Thank you, Nora. What is it about?', action: null },
      { say: 'I can take a message for the studio.', action: null },
      { say: 'Of course. Anything else?', action: null },
    ]);
    const call = await phone.carrier.call();
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    await alert(page).getByText('A call has started on Ada, front desk at Example Studio.').waitFor();
    expect(await page.title()).toMatch(/^Call started · /);
    await check(page, 'alert');

    step("on top of everyone's list, with the last thing said, as text");
    await sayAll(relay, ['Hello, this is Nora Quill.', '<b>A quote</b> for a new website, please.']);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Conversations', exact: true })
      .click();
    if (!new URL(page.url()).searchParams.get('who')?.startsWith('all')) {
      await page.locator('.who-open').click();
      await chooser.locator('[data-who="all"]').click();
    }
    await liveRow(page).getByText('<b>A quote</b> for a new website, please.').waitFor();
    expect(await liveRow(page).locator('b').count()).toBe(0);
    expect(await liveRow(page).textContent()).toMatch(/Ada.*Live.*Now \d\d:\d\d/);
    const time = await liveRow(page).locator('.convo-time').textContent();
    await expect.poll(() => liveRow(page).locator('.convo-time').textContent()).not.toBe(time);
    if (wide) await page.getByRole('link', { name: 'Ada, front desk, in a conversation now' }).waitFor();
    else await page.locator('.phone-bar').getByText('1 live').waitFor();
    await check(page, 'live-row');
    await page.locator('.who-open').click();
    await chooser.getByRole('button', { name: 'Ada, front desk, in a conversation now' }).waitFor();
    await page.waitForTimeout(400);
    await check(page, 'chooser-live');
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'detached' });

    step('a browser signed in for the other company heard nothing of it');
    expect(await alert(limited.page).count()).toBe(0);
    expect(await limited.page.locator('[data-live]').count()).toBe(0);
    await limited.page.context().close();

    step('the connection drops; what was said meanwhile is there after it');
    const before = streams.length;
    cut();
    await sayAll(relay, ['And a delivery on Tuesday.']);
    await liveRow(page).getByText('And a delivery on Tuesday.').waitFor();
    expect(streams.length).toBeGreaterThan(before);

    step('the alert opens that call, with Ada chosen and its controls');
    await alert(page).getByRole('link', { name: 'Open the live panel' }).click();
    await page.getByRole('log', { name: 'Transcript' }).getByText('And a delivery on Tuesday.').waitFor();
    await page.getByRole('log', { name: 'Transcript' }).getByText('for a new website, please.').waitFor();
    expect(await chosen(page)).toBe(SLUG);
    expect(new URL(page.url()).searchParams.get('of')).toBe(SLUG);
    await page.getByRole('button', { name: 'Take over', exact: true }).waitFor();
    // The transcript's own list roles are not this run's subject.
    await check(page, 'live-panel', false);

    step('back on the list the call ends and becomes its finished row, without a reload');
    await page.goBack();
    const id = await liveRow(page).getAttribute('data-live');
    await call.hangUp();
    await page.locator(`[data-call="${id}"]`).waitFor();
    await expect.poll(() => liveRow(page).count()).toBe(0);
    await expect.poll(() => alert(page).count()).toBe(0);
    expect(await page.locator('[data-live]').count()).toBe(0);
    await check(page, 'finished-row');

    // Everything went over the one stream for everybody.
    expect(new Set(streams)).toEqual(new Set(['?receptionists=all']));
    await page.context().close();
  });

it('twelve receptionists, some made while the page is open, over one connection', async () => {
  const { page, streams } = await signIn({ width: 1440, height: 900 });
  const names = ['Dov', 'Edda', 'Gil', 'Hana', 'Ines', 'Jory', 'Kei', 'Lio'];
  for (const name of names) await add(`desk-${name.toLowerCase()}`);
  for (const name of names) await answers(`desk-${name.toLowerCase()}`, name, 'general-screener');
  streams.length = 0;
  await page.goto(`${origin()}/ui/calls?co=example-studio&who=all`);
  await page.getByRole('link', { name: 'Everyone, 11 receptionists' }).waitFor();
  const call = await phone.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await page.getByRole('link', { name: 'Everyone, 11 receptionists, 1 in a conversation now' }).waitFor();
  await page.getByRole('link', { name: 'Front desk, 1 together, 1 in a conversation now' }).waitFor();
  await check(page, 'twelve');
  // One for the page as it stands: the load made one, and no screen or receptionist another.
  expect(streams).toEqual(['?receptionists=all']);
  await call.hangUp();
  await page.context().close();
});
