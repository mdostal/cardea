// Moving through a list with the keys, in a real browser on a real service (PANT-3644): on Home, under "Waiting
// for you", "j" and "k" move a visible focus from row to row, the buttons of the row in focus show their key, one
// "y" decides that one change and no other, and Enter opens the row. Nothing leaves this machine.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> \
//     npx vitest run --config e2e/vitest.config.ts e2e/keyboard-walk.e2e.ts
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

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

/** A change asked over the API: it waits for a person to approve it. */
async function ask(value: string): Promise<string> {
  const asked = await phone.api('settings.install.set', { key: 'public_base_url', value });
  expect(asked.status).toBe(202);
  return asked.body.data.pending_approval.id as string;
}

async function waitingIds(): Promise<string[]> {
  const listed = await phone.api('approvals.list', {});
  return (listed.body.data.approvals as { id: string }[]).map((one) => one.id);
}

/** What the page has in focus: the approval row it is in, and whether that row is drawn with a focus ring. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const row = document.activeElement?.closest<HTMLElement>('[data-row]');
    return {
      approval: row?.dataset.approvalId ?? null,
      ring: row ? getComputedStyle(row).outlineStyle : null,
    };
  });

/** The key drawn after a button's label (nothing when its row is not in focus). */
const hint = (page: Page, id: string, name: RegExp) =>
  page
    .locator(`[data-approval-id="${id}"]`)
    .getByRole('button', { name })
    .evaluate((button) => getComputedStyle(button, '::after').content);

it('j and k move a visible focus, the row in focus shows its keys, y decides that one, Enter opens it', async () => {
  const first = await ask('https://reception-one.example.test');
  const second = await ask('https://reception-two.example.test');
  expect(await waitingIds()).toEqual(expect.arrayContaining([first, second]));

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  await waiting.locator(`[data-approval-id="${first}"]`).waitFor();
  await waiting.locator(`[data-approval-id="${second}"]`).waitFor();
  const order = await waiting
    .locator('[data-approval-id]')
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.approvalId));
  const [top, next] = order;
  if (top === undefined || next === undefined) throw new Error('two approvals should wait');

  // Nothing is in focus yet: "y" does nothing.
  await page.keyboard.press('y');
  await page.waitForTimeout(300);
  expect(await waitingIds()).toEqual(expect.arrayContaining([first, second]));

  await page.keyboard.press('j');
  expect(await focus(page)).toEqual({ approval: top, ring: 'solid' });
  expect(await hint(page, top, /^Approve/)).toContain('y');
  expect(await hint(page, next, /^Approve/)).toBe('none');
  await page.keyboard.press('j');
  expect(await focus(page)).toEqual({ approval: next, ring: 'solid' });
  expect(await hint(page, top, /^Approve/)).toBe('none');
  await page.keyboard.press('k');
  expect((await focus(page)).approval).toBe(top);

  // One press approves the change in focus, and only that one.
  await page.keyboard.press('y');
  await expect.poll(async () => (await waitingIds()).includes(top), { timeout: 15_000 }).toBe(false);
  expect(await waitingIds()).toContain(next);
  await waiting.locator(`[data-approval-id="${top}"]`).waitFor({ state: 'detached' });

  await waiting.locator(`[data-approval-id="${next}"]`).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/ui/approvals/${encodeURIComponent(next)}`);
  expect(await waitingIds()).toContain(next);
  await page.context().close();
});
