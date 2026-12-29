// The browser smoke for the operator UI, run by `npm run ui:e2e` (plain Node, which strips the types).
// It builds the app, serves it from the fake operator listener with the real CSP, opens it in headless
// Chromium at the design width (400 x 720), checks the shell and steers the sample call. Without an installed Chromium it
// prints `skipped: no browser installed` and exits 0, so the command is safe on any machine.
// Install a browser with `npx playwright-core install chromium-headless-shell`, or name an existing
// Chromium binary in `CARDEA_UI_E2E_CHROMIUM`.
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { FAKE_CODE, type FakeServer, startFakeServer } from './fake-server.mjs';

export const SKIP_LINE = 'skipped: no browser installed';

/** Launches headless Chromium, or returns null when Playwright has no browser installed. */
async function launch(): Promise<Browser | null> {
  try {
    const executablePath = process.env.CARDEA_UI_E2E_CHROMIUM || undefined;
    return await chromium.launch({ headless: true, args: ['--disable-gpu'], executablePath });
  } catch (error) {
    if (error instanceof Error && /Executable doesn't exist|playwright[\w-]* install/i.test(error.message)) return null;
    throw error;
  }
}

function fail(message: string): never {
  console.error(`ui:e2e failed: ${message}`);
  process.exit(1);
}

/** Watches the sample call, stops and starts its recording, takes it over, says a line and ends it, as the operator does on a phone. */
async function steerTheCall(page: Page, sent: FakeServer['live'], problems: string[]) {
  const controls = page.getByRole('region', { name: 'Call controls' });
  const log = page.getByRole('log');
  const confirm = async (title: string, go: string) => {
    const sheet = page.getByRole('alertdialog', { name: title });
    await sheet.getByRole('button', { name: go }).click();
    await sheet.waitFor({ state: 'detached' });
  };
  // What the caller said is text, whatever it looks like.
  await log.getByText('It is about <b>a delivery</b>.').waitFor();
  await controls.getByText('Cardea is answering').waitFor();

  // The recording stops and starts, each after its question; the line follows the event.
  const recording = page.getByRole('region', { name: 'Recording', exact: true });
  await recording.getByText('Recording: on').waitFor();
  await recording.getByRole('button', { name: 'Stop recording' }).click();
  await confirm('Stop recording this call?', 'Stop recording');
  await recording.getByText('Recording: stopped by you').waitFor();
  await recording.getByRole('button', { name: 'Start recording' }).click();
  await confirm('Start recording this call?', 'Start recording');
  await recording.getByText('Recording: on').waitFor();

  // Cancelled: nothing happens. Confirmed: the banner comes with the event.
  await controls.getByRole('button', { name: 'End', exact: true }).click();
  await confirm('End this call?', 'Cancel');
  await controls.getByRole('button', { name: 'Take over' }).click();
  await confirm('Take over this call?', 'Take over');
  await controls.getByText('You have the conversation').waitFor();

  // The box has the focus: type and press Enter.
  await page.keyboard.type('Good morning, you are through to me.');
  await page.keyboard.press('Enter');
  await log.getByText('Good morning, you are through to me.').waitFor();

  await controls.getByRole('button', { name: 'End', exact: true }).click();
  await confirm('End this call?', 'End call');
  await page.getByRole('region', { name: 'Call outcome' }).waitFor();
  const ran = sent.filter((r) => r.name === 'calls.live.say' || 'confirm' in r.input).map((r) => r.name);
  const expected = 'calls.recording.stop,calls.recording.start,calls.live.take,calls.live.say,calls.live.end';
  if (ran.join() !== expected) problems.push(`the controls sent ${ran.join()}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (wide) problems.push('the live panel is wider than a phone');
}

/**
 * PANT-2739: on a 390 x 844 phone the bottom bar fits the width; each of its controls, and each screen in More's
 * sheet, is on screen and at least 44 x 44 px; a screen in the sheet is two taps away and the sheet closes behind it.
 */
async function checkThePhoneBar(page: Page, problems: string[], measured: string[]) {
  const size = { width: 390, height: 844 };
  await page.setViewportSize(size);
  const check = async (where: string, target: ReturnType<Page['locator']>) => {
    const name = ((await target.textContent()) ?? '').trim();
    const box = await target.boundingBox();
    if (!box) return problems.push(`${where} "${name}" has no box`);
    measured.push(`${where} ${name}: ${Math.round(box.width)} x ${Math.round(box.height)} at x ${Math.round(box.x)}`);
    if (box.x < 0 || box.y < 0 || box.x + box.width > size.width || box.y + box.height > size.height)
      problems.push(`${where} "${name}" is off the screen at ${JSON.stringify(box)}`);
    if (box.width < 44 || box.height < 44)
      problems.push(`${where} "${name}" is smaller than 44 px: ${JSON.stringify(box)}`);
  };
  const nav = page.getByRole('navigation', { name: 'Main' });
  const overflow = await page.evaluate(() => {
    const bar = document.querySelector('.nav');
    return document.documentElement.scrollWidth > window.innerWidth || (bar ? bar.scrollWidth > bar.clientWidth : true);
  });
  if (overflow) problems.push('the bottom bar or the page scrolls sideways at 390 px');
  const bar = nav.locator(':scope > ul > li > :first-child');
  for (let i = 0; i < (await bar.count()); i += 1) await check('bar', bar.nth(i));
  await nav.getByRole('button', { name: 'More' }).click();
  const sheet = page.getByRole('dialog', { name: 'More' });
  const links = sheet.getByRole('link');
  for (let i = 0; i < (await links.count()); i += 1) await check('sheet', links.nth(i));
  await check('sheet', sheet.getByRole('button', { name: 'Close' }));
  await sheet.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
  await sheet.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 400, height: 720 });
}

/**
 * PANT-3519, PANT-3817: at phone width, with the keyboard alone, the bar under the header opens the two companies and
 * the receptionists of the one on screen, renames a receptionist and gives its usual name back, and stays inside the screen.
 */
async function nameTheReceptionists(page: Page, problems: string[], measured: string[]) {
  const size = { width: 390, height: 844 };
  await page.setViewportSize(size);
  const summary = page.locator('.who-open').first();
  const menu = page.getByRole('dialog', { name: 'Choose a company and a receptionist' });
  await summary.focus();
  await page.keyboard.press('Enter');
  await menu.waitFor();
  const names = await menu.locator('.who-pick[data-receptionist]').allTextContents();
  if (names.length !== 4 || new Set(names).size !== 4) problems.push(`the menu lists ${names.join(' | ')}`);
  for (const business of [/^Example Studio/, /^Example Garden/])
    await menu.getByRole('region', { name: 'Companies' }).getByRole('button', { name: business }).waitFor();
  // Opening it moves in: wait for it to rest before measuring. The ring of a face in a call goes on as long as the call.
  await menu.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((one) => one.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
        .map((one) => one.finished),
    ),
  );
  const box = await menu.boundingBox();
  if (!box || box.x < 0 || box.x + box.width > size.width || box.y + box.height > size.height)
    problems.push(`the receptionist menu leaves the screen: ${JSON.stringify(box)}`);
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('the page scrolls sideways with the receptionist menu open');
  const targets = [summary, ...(await menu.getByRole('button').all()), ...(await menu.getByRole('link').all())];
  for (const target of targets) {
    const at = await target.boundingBox();
    const label = ((await target.textContent()) ?? '').trim();
    measured.push(`menu ${label}: ${Math.round(at?.width ?? 0)} x ${Math.round(at?.height ?? 0)}`);
    if (!at || at.width < 44 || at.height < 44) problems.push(`menu "${label}" is smaller than 44 px`);
  }
  const rename = async (from: string, keys: () => Promise<void>, to: string) => {
    const button = menu.getByRole('button', { name: `Rename ${from}`, exact: true });
    for (let i = 0; i < 20 && !(await button.evaluate((el) => el === document.activeElement)); i += 1)
      await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await menu.getByRole('textbox', { name: `New name for ${from}` }).waitFor();
    await keys();
    await menu.getByRole('button', { name: `Rename ${to}`, exact: true }).waitFor();
  };
  // The name is selected, so typing replaces it.
  const typeName = async () => {
    await page.keyboard.type('Reception downstairs');
    await page.keyboard.press('Enter');
  };
  await rename('Ada, front desk', typeName, 'Reception downstairs');
  if (!(await summary.textContent())?.includes('Reception downstairs')) problems.push('the top kept the old name');
  const usual = async () => {
    await menu.getByRole('button', { name: 'Use the usual name' }).focus();
    await page.keyboard.press('Enter');
  };
  await rename('Reception downstairs', usual, 'Ada, front desk');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  if (!(await summary.evaluate((el) => el === document.activeElement)))
    problems.push('Escape did not give the focus back to the receptionist menu');
  await page.setViewportSize({ width: 400, height: 720 });
}

/** Lets the held meeting in on the Meetings screen, which fits a narrow phone with its navigation. */
async function decideAboutAMeeting(page: Page, problems: string[]) {
  // On a phone's width Meetings is under More.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Meetings' }).click();
  const held = page.getByRole('region', { name: /^Held/ });
  // What the invitation says is text, whatever it looks like.
  await held.getByText('<b>Quarterly review</b> of the delivery plan').waitFor();
  for (const width of [360, 400]) {
    await page.setViewportSize({ width, height: 720 });
    // The menu scrolls horizontally inside the viewport. Its last link must be reachable
    // without scrolling the document itself.
    const last = page.getByRole('navigation', { name: 'Main' }).getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    const wide = await last.evaluate((link) => {
      const bounds = link.getBoundingClientRect();
      return (
        document.documentElement.scrollWidth > window.innerWidth ||
        Math.round(bounds.left) < 0 ||
        Math.round(bounds.right) > window.innerWidth
      );
    });
    if (wide) problems.push(`the Meetings screen or the navigation is wider than ${width} px`);
  }
  await held.getByRole('button', { name: 'Approve' }).click();
  const sheet = page.getByRole('alertdialog', { name: 'Let Cardea join this meeting?' });
  await sheet.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved: Cardea joins it at its start.').waitFor();
  await held.getByText('Nothing waits for you.').waitFor();
}

async function main() {
  const browser = await launch();
  if (!browser) {
    console.log(SKIP_LINE);
    if (process.env.CARDEA_VERIFY_STEP) process.exitCode = 77;
    return;
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  try {
    await build({ root, configFile: `${root}/vite.config.ts`, mode: 'production', logLevel: 'warn' });
  } catch (error) {
    await browser.close();
    throw error;
  }

  const server = await startFakeServer({ dist });
  const problems: string[] = [];
  const measured: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 720 } });
    page.on('console', (message) => {
      if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(`CSP: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== server.url && url.protocol !== 'data:') problems.push(`off-origin request: ${url.origin}`);
    });

    await page.goto(`${server.url}/`);
    // A production build starts signed out: sign in with the pairing code, which stays out of the address.
    await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor();
    await page.getByLabel('Pairing code').fill(FAKE_CODE);
    await page.getByRole('button', { name: 'Sign in' }).click();
    // Unknown address goes to Home (PANT-3419); the shell is one column with the bottom navigation.
    await page.waitForURL(`${server.url}/home`);
    if (page.url().includes('EFGH')) problems.push('the pairing code is in the address');
    await page.getByRole('heading', { level: 1, name: 'Home' }).waitFor();
    const layout = await page.locator('.shell').getAttribute('data-layout');
    if (layout !== 'one-column') problems.push(`layout at 400 px is ${layout}`);
    // The bar holds where the daily flows start; More opens the other entries (PANT-2739, PANT-3419).
    // A count badge reads after the name, so only the name is compared.
    const links = (await page.getByRole('navigation', { name: 'Main' }).getByRole('link').allTextContents()).map(
      (text) => text.replace(/\d.*$/, '').trim(),
    );
    const expected = ['Home', 'Talk', 'Conversations', 'Calendar'];
    if (links.join() !== expected.join()) problems.push(`navigation is ${links.join(', ')}`);
    await checkThePhoneBar(page, problems, measured);
    // The live panel is the Live tab under Conversations.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: /^Conversations/ })
      .click();
    await page.setViewportSize({ width: 390, height: 844 });
    const groups = page.getByRole('navigation', { name: 'Conversations screens' });
    for (const name of [/^Conversations$/, /^Waiting(?! replies)/, /^Live$/]) {
      const bounds = await groups.getByRole('link', { name }).boundingBox();
      if (!bounds || bounds.x < 0 || bounds.x + bounds.width > 390)
        problems.push(`Conversation heading outside phone: ${name}`);
    }
    await page.getByRole('navigation', { name: 'Conversations screens' }).getByRole('link', { name: 'Live' }).click();
    await page.getByRole('heading', { level: 1, name: 'Live' }).waitFor();

    // Signed in, the menu at the top lists the receptionists with the session's token.
    await page.locator('.who-open').first().waitFor();
    await nameTheReceptionists(page, problems, measured);

    await steerTheCall(page, server.live, problems);

    await page
      .getByRole('navigation', { name: 'Conversations screens' })
      .getByRole('link', { name: 'Conversations' })
      .click();
    await page.getByRole('heading', { level: 1, name: 'Conversations' }).waitFor();

    await decideAboutAMeeting(page, problems);

    // From 900 px: two panes, the eleven entries in the side navigation and no More.
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.locator('.shell[data-layout="two-pane"]').waitFor();
    const side = page.getByRole('complementary').getByRole('navigation', { name: 'Main' });
    if ((await side.getByRole('link').count()) !== 11)
      problems.push('the side navigation does not hold the eleven entries');
    if (await side.getByRole('button', { name: 'More' }).count()) problems.push('More shows from 900 px');
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  } finally {
    await browser.close();
    await server.close();
  }

  if (process.env.CARDEA_UI_E2E_MEASURES) for (const line of measured) console.log(line);
  if (problems.length > 0) fail(problems.join('\n'));
  console.log(
    'ui:e2e ok: sign-in, shell, live controls, meetings, navigation and layouts work under the CSP with no off-origin requests',
  );
}

await main();
