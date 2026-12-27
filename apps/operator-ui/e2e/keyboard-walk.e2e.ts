// The five main paths with the keyboard only (PANT-3620), in a signed-in browser against the real service: adding a
// receptionist, a typed talk, one approval, one held booking and switching answering on. No mouse, no `click()` and
// no script moves the focus: only Tab, arrows, Space, Enter and typed letters. At every stop the focus must be
// drawn, on the screen and not under a bar.
//
// The same walk writes down what a screen reader is given: the name and role the browser computes for each stop, and
// each message of a live region. A message may not be given twice. This is what Chromium hands to a screen reader; it
// is not a run of NVDA, JAWS or VoiceOver, which each decide what to speak.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_WALK=<file> also writes the whole walk as text.
//
// The second test moves through a list with the keys (PANT-3644): on Home, under "Waiting for you", "j" and "k" move
// a visible focus from row to row, the buttons of the row in focus show their key, one "y" decides that one change
// and no other, and Enter opens the row.
import { writeFileSync } from 'node:fs';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bookingAccounts } from '../../receptionist/test/support/booking-accounts.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const step = (text: string) => process.stdout.write(`  - ${text}\n`);

let browser: Browser;
let phone: LivePhone;
const NOWHERE = 'the focus is nowhere';
const walked: string[] = [];
const problems = new Set<string>();

beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ adapters: bookingAccounts().adapters });
});
afterAll(async () => {
  if (process.env.CARDEA_UI_E2E_WALK) writeFileSync(process.env.CARDEA_UI_E2E_WALK, `${walked.join('\n')}\n`);
  await browser?.close();
  await phone?.close();
});

/** Writes down every message a live region is given, with the time, from the first moment of the page. */
function listen() {
  const w = window as unknown as { heard: { at: number; text: string }[] };
  w.heard = [];
  const last = new WeakMap<Element, string>();
  const hear = (from: Node) => {
    const start = from instanceof Element ? from : from.parentElement;
    // A log is read by what is added to it, never as a whole again.
    if (start?.parentElement?.closest('[role="log"]')) {
      const line = (start.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (line) w.heard.push({ at: Date.now(), text: line });
      return;
    }
    const regions = new Set<Element>();
    const up = start?.closest('[role="status"],[role="alert"],[role="log"],[aria-live]');
    if (up) regions.add(up);
    for (const one of start?.querySelectorAll('[role="status"],[role="alert"],[aria-live]') ?? []) regions.add(one);
    for (const region of regions) {
      if (region.getAttribute('aria-live') === 'off' || region.closest('[aria-hidden="true"],[hidden]')) continue;
      const text = (region.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (last.get(region) === text) continue;
      last.set(region, text);
      if (text) w.heard.push({ at: Date.now(), text });
    }
  };
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'characterData') hear(change.target);
      else for (const node of change.addedNodes) hear(node);
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });
}

/** What is wrong with how the focus shows where it is now, or null. */
function focusProblem(): string | null {
  const at = document.activeElement;
  if (!at || at === document.body) return 'the focus is nowhere';
  // A title takes the focus after a page change so that it is read; it is no control and draws no ring.
  if (at.matches('[tabindex="-1"]')) return null;
  const drawn = (el: Element | null) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    return (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
  };
  const label = at.closest('label') ?? (at.id ? document.querySelector(`label[for="${CSS.escape(at.id)}"]`) : null);
  if (!drawn(at) && !drawn(label)) return 'no focus ring';
  const shown = [at, label].filter((el): el is Element => el !== null);
  const box = shown.map((el) => el.getBoundingClientRect()).find((r) => r.width > 1 && r.height > 1);
  if (!box) return 'the focused control has no size';
  if (box.bottom <= 0 || box.top >= innerHeight) return 'the focus is off the screen';
  const x = Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 1);
  const y = Math.min(Math.max(box.top + Math.min(box.height / 2, 20), 1), innerHeight - 1);
  const top = document.elementFromPoint(x, y);
  return shown.some((el) => el.contains(top) || top?.contains(el))
    ? null
    : `covered by ${top?.tagName}.${top?.className}`;
}

class Keys {
  constructor(readonly page: Page) {}

  /** Checks and writes down where the focus is. */
  async stop(lostIsFine = false) {
    const said = (
      await this.page
        .locator('*:focus')
        .first()
        .ariaSnapshot({ timeout: 500 })
        .catch(() => '(nothing)')
    )
      .split('\n')[0]
      ?.replace(/^- /, '');
    walked.push(`    ${said}`);
    let wrong = await this.page.evaluate(focusProblem);
    // The page glides to a control below; it has to be there soon.
    for (let i = 0; i < 12 && wrong; i += 1) {
      if (lostIsFine && wrong === NOWHERE) return;
      await this.page.waitForTimeout(100);
      wrong = await this.page.evaluate(focusProblem);
    }
    if (wrong) problems.add(`${new URL(this.page.url()).pathname}: ${said}: ${wrong}`);
  }

  /** Tabs until the focus is on `target`; Shift+Tab with `back`. */
  async to(target: Locator, back = false) {
    await target.waitFor();
    const there = () => target.evaluate((el) => el === document.activeElement).catch(() => false);
    for (let i = 0; i < 140; i += 1) {
      if (await there()) return;
      await this.page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
      // Past the last control the focus is in the browser's own bar for one step.
      await this.stop(true);
    }
    throw new Error(`140 tabs did not reach ${target}`);
  }

  async press(target: Locator, key = 'Enter') {
    await this.to(target);
    walked.push(`  ${key}`);
    await this.page.keyboard.press(key);
  }

  /** After an answer the focus may not fall back to the top of the page. */
  async settled() {
    await this.page.waitForTimeout(1000);
    walked.push('  the focus is then on:');
    await this.stop();
  }

  async type(target: Locator, text: string) {
    await this.to(target);
    walked.push(`  types "${text}"`);
    await this.page.keyboard.type(text);
  }

  /** After a move to another page the focus is on its title, so it is read. */
  async arrived(title: RegExp) {
    await expect.poll(() => this.page.evaluate(() => document.activeElement?.textContent ?? '')).toMatch(title);
    walked.push(`  arrives at: ${await this.page.title()}`);
    await this.stop();
  }

  /** The messages since the last call; the same one twice within two seconds is a problem. */
  async heard(): Promise<string[]> {
    const all = await this.page.evaluate(() => {
      const w = window as unknown as { heard: { at: number; text: string }[] };
      return w.heard.splice(0);
    });
    for (const [i, one] of all.entries()) {
      walked.push(`  said: ${one.text}`);
      if (all.slice(0, i).some((before) => before.text === one.text && one.at - before.at < 2000))
        problems.add(`${new URL(this.page.url()).pathname}: said twice: ${one.text}`);
    }
    return all.map((one) => one.text);
  }
}

it('five paths are finished with the keyboard only, and what a screen reader is given is written down', {
  timeout: 300_000,
}, async () => {
  const start = new Date(Date.now() + 2 * 24 * 3600_000);
  start.setUTCHours(17, 0, 0, 0);
  const set = await phone.h.run(['settings', 'set', SLUG, 'booking.event_type', '101'], {
    confirm: true,
    isTerminal: true,
  });
  expect(set.exitCode, set.err).toBe(0);

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  await page.addInitScript(listen);
  const keys = new Keys(page);
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const menu = (name: string) =>
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${name}\\b`) });

  walked.push('Sign in');
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await keys.type(page.getByLabel('Pairing code'), await pairingCode(phone.h.home));
  await page.keyboard.press('Enter');
  await menu('Talk').waitFor();
  await keys.heard();

  walked.push('', '1. Add a receptionist');
  await keys.press(menu('Settings'));
  await keys.arrived(/Settings/);
  await keys.press(page.getByRole('link', { name: 'Add another receptionist' }));
  await keys.type(page.getByLabel("Assistant's name", { exact: true }), 'Nora');
  await keys.press(button('Skip to review'));
  await page.getByRole('heading', { name: 'Call recording' }).waitFor();
  await keys.press(button('Next'));
  await keys.press(button('Create'));
  await page.locator('#finished-title').waitFor();
  await keys.settled();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('finished-title');
  await keys.heard();
  step('a receptionist is set up');

  walked.push('', '2. A typed talk');
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/home`);
  phone.h.script([
    { say: 'Hello, you have reached Example Studio. How can I help?', action: null },
    { say: 'We are open on Thursday.', action: null },
  ]);
  await keys.press(menu('Talk'));
  await keys.arrived(/Talk/);
  await keys.press(button('Talk by typing'));
  const box = page.locator('#talk-text');
  await box.waitFor();
  await keys.type(box, 'Are you open on Thursday?');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.locator('ol.transcript li').count()).toBeGreaterThan(2);
  await keys.heard();
  step('a typed talk went back and forth');
  await keys.press(button(/^End/));
  await keys.settled();
  await keys.heard();

  walked.push('', '3. One approval');
  const asked = await phone.api('settings.install.set', {
    key: 'public_base_url',
    value: 'https://studio.example.com',
  });
  expect(asked.status).toBe(202);
  await keys.press(menu('Home'));
  await keys.arrived(/Home/);
  await keys.press(button(/^Turn it down/).first());
  await expect.poll(async () => (await phone.api('approvals.list', {})).body.data.approvals.length).toBe(0);
  await keys.settled();
  await keys.heard();
  step('an approval was decided');

  walked.push('', '4. One held booking');
  const booked = await phone.api('booking.create', {
    slug: SLUG,
    title: 'Portfolio review',
    start: start.toISOString(),
    attendees: [{ name: 'Sam Example', email: 'sam@example.com' }],
  });
  expect(booked.status, JSON.stringify(booked.body)).toBe(200);
  await keys.press(menu('Calendar'));
  await keys.arrived(/Calendar/);
  await page.getByText('Portfolio review').first().waitFor();
  await keys.press(button('Turn it down'));
  await page.getByText('Booking request turned down.').waitFor();
  await keys.settled();
  await keys.heard();
  step('a held booking was decided');

  walked.push('', '5. Switch answering on');
  await keys.press(menu('Settings'));
  await keys.arrived(/Settings/);
  await keys.press(button('Switch answering on'));
  await button('Approve').waitFor();
  await keys.settled();
  await keys.press(button('Approve'));
  await page.getByText('On. It answers people who call or write.').waitFor();
  await keys.settled();
  step('answering is switched on');
  await keys.heard();

  expect([...problems], 'focus or speech problems').toEqual([]);
  await page.context().close();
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
const rowInFocus = (page: Page) =>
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

  // Rows of earlier tests may come first; "j" steps down to the first change.
  for (let i = 0; i < 20 && (await rowInFocus(page)).approval !== top; i += 1) await page.keyboard.press('j');
  expect(await rowInFocus(page)).toEqual({ approval: top, ring: 'solid' });
  expect(await hint(page, top, /^Approve/)).toContain('y');
  expect(await hint(page, next, /^Approve/)).toBe('none');
  await page.keyboard.press('j');
  expect(await rowInFocus(page)).toEqual({ approval: next, ring: 'solid' });
  expect(await hint(page, top, /^Approve/)).toBe('none');
  await page.keyboard.press('k');
  expect((await rowInFocus(page)).approval).toBe(top);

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
