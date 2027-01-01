// Insights (s34, PANT-3892), in a signed-in browser against the real service, with a company of five receptionists and
// another of one. Every number on the page is pressed, and the list it opens says and holds the same number; so do the
// steps of the charts. One receptionist alone is compared with nobody, and a new one hears what will be here. At 1440
// and 390 px, light and dark: nothing scrolls sideways and axe finds nothing. Then the page by keyboard alone.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves the pictures.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withRegistry, writeAssistant, writeJob, writePairing } from '../../receptionist/src/assistants/store.js';
import { type CallWrite, recordCall, recordMissedCall } from '../../receptionist/src/calls/sqlite-store.js';
import { defaultCharacterDir } from '../../receptionist/src/character/default.js';
import { importCharacterFromFolder } from '../../receptionist/src/character/store.js';
import { addLine } from '../../receptionist/src/phone/lines.js';
import { ReceptionistStores } from '../../receptionist/src/store/receptionist-store.js';
import type { Slug } from '../../receptionist/src/store/slug.js';
import { openSystemStore } from '../../receptionist/src/store/system-store.js';
import { callWithMessage, facts, message } from '../../receptionist/test/calls-store/fixtures.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const SHOTS = process.env.CARDEA_UI_E2E_SHOTS;
const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

const DESK = SLUG as Slug;
const PEOPLE = [
  [DESK, 'ada', 'Ada', 'external-receptionist'],
  ['evening-desk', 'dora', 'Dora', 'external-receptionist'],
  ['screener-desk', 'bram', 'Bram', 'general-screener'],
  ['sales-desk', 'cleo', 'Cleo', 'sales'],
  ['projects-desk', 'finn', 'Finn', 'sales'],
] as const;

let browser: Browser;
let phone: LivePhone;

/** A time on the day `days` ago, by the clock of this computer. */
const on = (days: number, hour: number, minute = 0) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour, minute);
};

/** Five receptionists of one company and two weeks of calls, which are the same on every run. */
async function company() {
  const { home } = phone.h;
  importCharacterFromFolder(home, SLUG, defaultCharacterDir(), { adapter: 'default', source: 'default' });
  for (const [role, slug, name, job] of PEOPLE) {
    await writeAssistant(home, { slug, name, personality: {}, character: slug === 'ada' ? 'default' : null });
    await writePairing(home, { role, audience: 'outside', defaultAssistant: slug, allowed: [] });
    await writeJob(home, role, job);
  }
  const line = await withRegistry(home, async (store) => {
    await store.run("update phone_lines set label = 'Main line'");
    return (await store.all<{ line_id: string }>('select line_id from phone_lines'))[0]?.line_id as string;
  });

  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  // How many calls a day each has, today and back, and how many of ten somebody misses.
  const busy: Record<string, { a: number; missed: number; minutes: number }> = {
    [DESK]: { a: 4, missed: 1, minutes: 3 },
    'evening-desk': { a: 1, missed: 4, minutes: 2 },
    'screener-desk': { a: 3, missed: 0, minutes: 1 },
    'sales-desk': { a: 2, missed: 2, minutes: 8 },
  };
  for (const [slug, { a, missed, minutes }] of Object.entries(busy)) {
    const store = await stores.get(slug as Slug);
    for (let day = 1; day <= 12; day += 1) {
      for (let n = 0; n < a + ((day * 3) % 4); n += 1) {
        const id = `${slug}-${day}-${n}`;
        const start = on(day, 8 + ((n * 3 + day) % 11), n * 7);
        const seq = day * 10 + n;
        const caller = (seq * 7) % 23;
        const contactId = `ct_${caller}`;
        const from = caller === 5 ? null : `+155555501${String(caller).padStart(2, '0')}`;
        const channelId = 'channel.phone-plivo';
        if (seq % 10 < missed) {
          const at = start.toISOString();
          await recordMissedCall(store, {
            callId: id,
            contactId,
            kind: 'busy',
            startedAt: at,
            endedAt: at,
            channelId,
            ends: { from, line },
          });
          continue;
        }
        const end = new Date(start.getTime() + minutes * 60_000 + n * 20_000).toISOString();
        const { message: _message, ...bare } = callWithMessage(1);
        const call: CallWrite = {
          ...bare,
          callId: id,
          contactId,
          endedAt: end,
          facts: facts({ startedAt: start.toISOString(), channelId }),
          outcome: { kind: 'ended', why: n % 3 === 1 ? 'caller_hung_up' : 'completed' },
          ends: { from, line },
          summary: 'Asked about a new website.',
        };
        if (slug === 'screener-desk' && n % 2 === 0)
          call.outcome = { kind: 'forwarded', targetId: 'owner', mode: 'cold', reached: n === 0 ? 'yes' : 'unknown' };
        else if (n % 4 === 0) {
          call.outcome = { kind: 'message_taken', messageId: `m-${id}`, why: 'caller_chose' };
          call.message = message(1, { id: `m-${id}`, contactId, callerName: `Caller ${caller}`, createdAt: end });
        }
        await recordCall(store, call);
        if (slug !== 'evening-desk')
          await store.run(
            "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, ?, 'm', ?, '{}')",
            [id, 60 + (seq % 30), end],
          );
        if (n === 0)
          await store.run(
            `insert into call_action_items (call_id, idx, text, owner, kind, due, done_at)
               values (?, 0, 'Send the quote', 'operator', 'request', ?, null)`,
            [id, day % 3 === 0 ? '2026-01-05' : null],
          );
      }
    }
  }
  await stores.closeAll();
  await registry.close();
}

beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({
    async afterInit(h) {
      for (const [slug] of PEOPLE.slice(1)) {
        const more = ['--yes', '--brand', 'Example Studio', '--blurb', 'Design consulting.', '--no-record-audio'];
        const run = await h.run(['receptionist', 'add', slug, ...more]);
        if (run.err !== '') throw new Error(run.err);
      }
    },
  });
  await company();
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

const origin = () => new URL(phone.operatorUrl).origin;

async function signIn(viewport: { width: number; height: number }, reducedMotion: 'reduce' | 'no-preference') {
  const page = await (await browser.newContext({ viewport, reducedMotion, bypassCSP: true })).newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => process.stdout.write(`    page error: ${error.message}\n`));
  await page.goto(`${origin()}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.who-open').waitFor();
  return page;
}

/** Everything axe finds, and whether the page scrolls sideways; a picture of each when asked for. */
async function check(page: Page, name: string) {
  await page.addScriptTag({ content: axeSource });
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
    expect.soft(found, `${name}, ${colorScheme}`).toEqual([]);
    const width = page.viewportSize()?.width;
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${width}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect.soft(sideways, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
}

const insights = (page: Page) => page.getByRole('heading', { level: 1, name: /^Insights/ });
const picks = (page: Page) => page.locator('.insights-body');

/** Every link on the page that says a number of something: where to, how many, and what the page says of it. */
const numbers = (page: Page) =>
  picks(page)
    .locator('a[href*="/ui/calls"]')
    .evaluateAll((all) =>
      all.flatMap((one) => {
        // The part of a picture has its number in its title; a time and a score say what they are over.
        const said = one.getAttribute('aria-label') ?? one.getAttribute('title') ?? one.textContent ?? '';
        const of = / (?:in|over) (\d+) /.exec(said) ?? /(?:^|: |[a-z] )(\d+)\b/.exec(said);
        const href = one.getAttribute('href') ?? '';
        return of ? [{ href, n: Number(of[1]), said }] : [];
      }),
    );

/** The list behind an address: what it says there are, and the rows on it with every page read. */
async function listed(page: Page, href: string): Promise<{ said: number; rows: number }> {
  await page.goto(`${origin()}${href}`);
  const people = href.includes('view=people');
  const list = page.getByRole('list', { name: people ? 'People who called' : 'Conversations' });
  await list.locator('li').first().waitFor();
  const more = page.getByRole('button', { name: 'Load more' });
  while ((await more.count()) > 0) {
    const before = await list.locator('li').count();
    await more.click();
    await expect.poll(() => list.locator('li').count()).toBeGreaterThan(before);
  }
  const words = await page.locator('#main').getByRole('status').filter({ hasText: /\d/ }).first().textContent();
  return { said: Number(/\d+/.exec(words ?? '')?.[0]), rows: await list.locator('li').count() };
}

for (const viewport of [WIDE, NARROW])
  it(`who did what, at ${viewport.width} px`, async () => {
    const page = await signIn(viewport, 'reduce');

    step('Insights is in the menu, and opens on the last 7 days of everyone');
    const menu = page.getByRole('navigation', { name: 'Main' });
    if (viewport === NARROW) {
      await menu.getByRole('button', { name: 'More' }).click();
      await page.getByRole('dialog').getByRole('link', { name: 'Insights' }).click();
    } else await menu.getByRole('link', { name: 'Insights' }).click();
    await insights(page).waitFor();
    await page.goto(`${origin()}/ui/insights?who=all`);
    await page.getByRole('table', { name: 'Who did what' }).waitFor();
    await page.getByRole('heading', { level: 1, name: 'Insights Everyone at Example Studio' }).waitFor();
    expect(await page.getByLabel('When').inputValue()).toBe('week');
    const table = page.getByRole('table', { name: 'Who did what' });
    expect(await table.getByRole('rowheader').count()).toBe(6);
    await check(page, 'everyone');
    if (SHOTS)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(200);
        await page.screenshot({
          path: join(SHOTS, `everyone-whole-${viewport.width}-${colorScheme}.png`),
          fullPage: true,
        });
      }

    step('sorted by the calls put through, by a press on the head of the column');
    if (viewport === WIDE) {
      await table.getByRole('button', { name: 'Put through' }).click();
      expect(await table.getByRole('rowheader').first().textContent()).toContain('Bram');
    }

    if (viewport === WIDE) {
      step('every number opens its conversations, as many as it says');
      await page.goto(`${origin()}/ui/insights?who=all`);
      await table.waitFor();
      for (const more of await page.getByText('The numbers as a table').all()) await more.click();
      const found = await numbers(page);
      const asked = new Map(found.map((one) => [one.href, one]));
      expect(asked.size).toBeGreaterThan(60);
      step(`${found.length} numbers, ${asked.size} lists`);
      // Two numbers that open one list must be one number.
      for (const one of found) expect(one.n, one.said).toBe(asked.get(one.href)?.n);
      for (const { href, n, said } of asked.values()) {
        const list = await listed(page, href);
        expect.soft(list, `${said}: ${href}`).toEqual({ said: n, rows: n });
      }

      step('a number narrows Conversations, which says to what, and one press takes that off');
      await page.goto(`${origin()}/ui/insights?who=all`);
      await table.getByRole('link', { name: /put through, Bram, screener$/ }).click();
      await page.getByRole('button', { name: /not only: Put through/ }).waitFor();
      await check(page, 'opened-list');
      await page.goBack();
      await table.waitFor();
    }

    step('one receptionist: no comparison with others');
    await page.goto(`${origin()}/ui/insights?who=screener-desk&when=month`);
    await page.getByRole('heading', { name: 'What happened' }).waitFor();
    expect(await page.getByRole('table', { name: 'Who did what' }).count()).toBe(0);
    expect(await page.locator('.who-did').count()).toBe(0);
    await check(page, 'one');
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `one-whole-${viewport.width}.png`), fullPage: true });

    step('a new receptionist hears what will be here');
    await page.goto(`${origin()}/ui/insights?who=projects-desk`);
    await page.getByRole('heading', { name: 'Nothing to show yet' }).waitFor();
    expect(await page.locator('.figure-tiles').count()).toBe(0);
    await check(page, 'nothing-yet');
    await page.context().close();
  });

it('Insights by keyboard alone', async () => {
  const page = await signIn(WIDE, 'reduce');
  await page.keyboard.press('g');
  await page.keyboard.press('i');
  await insights(page).waitFor();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('who did what');
  await page.keyboard.press('Enter');
  await insights(page).waitFor();
  await page.goto(`${origin()}/ui/insights?who=all`);
  const table = page.getByRole('table', { name: 'Who did what' });
  await table.waitFor();
  const reach = async (target: Locator) => {
    for (let tab = 0; tab < 150; tab += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press('Tab');
      // The pictures are never stopped at: their numbers are in the tables.
      expect(await page.evaluate(() => document.activeElement?.closest('[aria-hidden="true"]') === null)).toBe(true);
    }
    throw new Error(`Tab never reached ${target}`);
  };
  await reach(table.getByRole('button', { name: 'Missed' }));
  await page.keyboard.press('Enter');
  expect(await table.getByRole('columnheader', { name: 'Missed' }).getAttribute('aria-sort')).toBe('descending');
  await reach(table.getByRole('link', { name: /missed calls?, Dora/ }));
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 1, name: /^Conversations/ }).waitFor();
  expect(new URL(page.url()).searchParams.get('type')).toBe('missed');
  await page.context().close();
});
