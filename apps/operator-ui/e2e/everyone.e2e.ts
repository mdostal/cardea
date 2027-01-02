// All conversations in one place (s34, PANT-3817), in a signed-in browser against the real service, with a company of
// three receptionists and another of one. Everyone's conversations together, then Yesterday, one phone line and the
// people who called; a call of a receptionist who is not selected opens from its row, and Back finds the list as it
// was. An old address of a call finds who holds it. At 1440 and 390 px, light and dark: nothing scrolls sideways and
// axe finds nothing. Then the same at 1440 px with the keyboard alone.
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

const SCREENER = 'screener-desk' as Slug;
const SALES = 'sales-desk' as Slug;
const NORA = '+13125550142';
const TOMAS = '+13125550118';

let browser: Browser;
let phone: LivePhone;

/** A time on the day `days` ago, by the clock of this computer. */
const on = (days: number, hour: number, minute = 0) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour, minute);
};

/** Three receptionists of one company, each somebody else's job, with a phone line each for two of them. */
async function company() {
  const { home } = phone.h;
  importCharacterFromFolder(home, SLUG, defaultCharacterDir(), { adapter: 'default', source: 'default' });
  const people = [
    [SLUG, 'ada', 'Ada', 'external-receptionist'],
    [SCREENER, 'bram', 'Bram', 'general-screener'],
    [SALES, 'cleo', 'Cleo', 'sales'],
  ] as const;
  for (const [role, slug, name, job] of people) {
    // Ada wears the shipped character, which has a still picture; the others have their initials.
    await writeAssistant(home, { slug, name, personality: {}, character: slug === 'ada' ? 'default' : null });
    await writePairing(home, { role, audience: 'outside', defaultAssistant: slug, allowed: [] });
    await writeJob(home, role, job);
  }
  const sales = { account: SALES, carrier: 'numbers.plivo', channel: 'channel.phone-plivo', id: 'n2' };
  await addLine(home, { ...sales, number: '+13125550160' });
  const lines = await withRegistry(home, async (store) => {
    await store.run("update phone_lines set label = 'Sales line' where provider_id = 'n2'");
    await store.run("update phone_lines set label = 'Main line' where provider_id <> 'n2'");
    return store.all<{ label: string; line_id: string }>('select label, line_id from phone_lines');
  });
  const lineOf = (label: string) => lines.find((line) => line.label === label)?.line_id as string;

  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  const call = (id: string, contact: string, start: Date, minutes: number, over: Partial<CallWrite>): CallWrite => {
    const { message: _message, ...bare } = callWithMessage(1);
    return {
      ...bare,
      callId: id,
      contactId: contact,
      endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
      facts: facts({ startedAt: start.toISOString(), channelId: 'channel.phone-plivo' }),
      outcome: { kind: 'ended', why: 'completed' },
      ...over,
    };
  };
  const words = (id: string, contact: string, callerName: string, at: Date): Partial<CallWrite> => ({
    outcome: { kind: 'message_taken', messageId: `m-${id}`, why: 'caller_chose' },
    message: message(1, { id: `m-${id}`, contactId: contact, callerName, createdAt: at.toISOString() }),
  });
  const ends = (from: string | null, label: string) => ({ ends: { from, line: lineOf(label) } });

  const ada = await stores.get(SLUG as Slug);
  const bram = await stores.get(SCREENER);
  const cleo = await stores.get(SALES);
  await recordCall(
    ada,
    call('ada-1', 'ct_nora', on(1, 9), 3, {
      ...words('ada-1', 'ct_nora', 'Nora Quill', on(1, 9, 3)),
      ...ends(NORA, 'Main line'),
      summary: 'Wants a quote for a new website; free after 3 pm on weekdays.',
    }),
  );
  await recordCall(
    bram,
    call('bram-1', 'ct_nora', on(1, 11), 2, {
      ...ends(NORA, 'Main line'),
      outcome: { kind: 'forwarded', targetId: 'owner', mode: 'cold', reached: 'yes' },
      summary: 'Asked whether the quote was on its way.',
    }),
  );
  await recordMissedCall(bram, {
    callId: 'bram-2',
    contactId: 'ct_hidden',
    kind: 'busy',
    startedAt: on(1, 14).toISOString(),
    endedAt: on(1, 14).toISOString(),
    channelId: 'channel.phone-plivo',
    ends: { from: null, line: lineOf('Main line') },
  });
  await recordCall(
    cleo,
    call('cleo-1', 'ct_tomas', on(1, 16), 7, {
      facts: facts({
        startedAt: on(1, 16).toISOString(),
        channelId: 'channel.phone-plivo',
        recordingMode: 'audio',
        audioRecordingId: 'rec-1',
      }),
      ...words('cleo-1', 'ct_tomas', 'Tomas Verrick', on(1, 16, 7)),
      ...ends(TOMAS, 'Sales line'),
      summary: 'Asked for the price list by Thursday.',
    }),
  );
  await recordCall(
    cleo,
    call('cleo-2', 'ct_tomas', on(4, 10), 1, { ...ends(TOMAS, 'Sales line'), summary: 'Asked for opening hours.' }),
  );
  await recordMissedCall(ada, {
    callId: 'ada-2',
    contactId: 'ct_vera',
    kind: 'unseen',
    startedAt: on(3, 12).toISOString(),
    endedAt: on(3, 12).toISOString(),
    channelId: 'channel.phone-plivo',
    ends: { from: '+13125550177', line: lineOf('Main line') },
  });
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
      for (const slug of [SCREENER, SALES]) {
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

/** Half a minute of silence as a WAV file: 8 kHz, one channel, 8 bits. */
function silence(): Buffer {
  const samples = 30 * 8000;
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

const rows = (page: Page) => page.getByRole('list', { name: 'Conversations' }).locator('li');
const handled = (page: Page) => rows(page).evaluateAll((all) => all.map((row) => row.getAttribute('data-call')));
const status = (page: Page) =>
  page
    .locator('#main')
    .getByRole('status')
    .filter({ hasText: /conversation|call|person|people/ });

for (const viewport of [WIDE, NARROW])
  it(`everyone's conversations in one list, at ${viewport.width} px`, async () => {
    const page = await signIn(viewport, 'no-preference');
    const wide = viewport === WIDE;

    step('Home shows one receptionist, by name');
    if (wide) await page.getByRole('navigation', { name: 'Whose page this is' }).getByText('Showing').waitFor();
    else await page.locator('.phone-bar').getByText('Ada, front desk').waitFor();
    await check(page, 'home');

    step('Conversations opens on everyone of the company');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Conversations' }).click();
    await expect.poll(() => handled(page)).toEqual(['cleo-1', 'bram-2', 'bram-1', 'ada-1', 'ada-2', 'cleo-2']);
    expect(new URL(page.url()).searchParams.get('who')).toBe('all');
    await page.getByRole('heading', { level: 1, name: 'Conversations Everyone at Example Studio' }).waitFor();
    expect(await rows(page).first().textContent()).toMatch(/Tomas Verrick.*Sales line.*Cleo.*Message left/);
    await page.getByRole('button', { name: 'Missed 2' }).waitFor();
    if (wide) {
      const names = await page
        .locator('.who-bar .who-face')
        .evaluateAll((all) => all.map((one) => one.querySelector('.sr-only')?.textContent));
      expect(names).toEqual(['Everyone, 3 receptionists', 'Ada, front desk', 'Bram, screener', 'Cleo, sales']);
      // Ada's own picture is on her button; the others have their initials.
      await page.locator('.who-bar [data-who="studio"] .face img').waitFor();
      expect(await page.locator('.who-bar [data-who="sales-desk"] .face').textContent()).toBe('C');
    }
    await check(page, 'everyone');

    step('Play stays a round button beside the row, also while the recording plays');
    const recorded = rows(page).first();
    const play = recorded.locator('.play');
    await page.route('**/recording', (route) => route.fulfill({ contentType: 'audio/wav', body: silence() }));
    const shape = async () => {
      const [button, link, row] = [
        await play.boundingBox(),
        await recorded.getByRole('link').boundingBox(),
        await recorded.boundingBox(),
      ];
      if (!button || !link || !row) throw new Error('the row is not drawn');
      return { button, link, height: row.height };
    };
    const idle = await shape();
    await play.click();
    await recorded.locator('.play[data-state="playing"]').waitFor();
    const playing = await shape();
    for (const { button, link } of [idle, playing]) {
      expect(Math.abs(button.width - button.height)).toBeLessThan(1);
      expect(button.width).toBeLessThan(60);
      expect(link.x + link.width).toBeLessThanOrEqual(button.x);
    }
    expect(playing.height).toBe(idle.height);
    await check(page, 'playing');
    await play.click();
    await recorded.locator('.play[data-state="idle"]').waitFor();

    step('Yesterday');
    await page.getByLabel('When').selectOption('yesterday');
    await expect.poll(() => handled(page)).toEqual(['cleo-1', 'bram-2', 'bram-1', 'ada-1']);
    await expect.poll(() => status(page).textContent()).toContain('4 conversations');

    step('one phone line');
    await page.getByLabel('Phone line').selectOption({ label: 'Main line' });
    await expect.poll(() => handled(page)).toEqual(['bram-2', 'bram-1', 'ada-1']);
    expect(page.url()).toMatch(/when=yesterday/);
    expect(page.url()).toMatch(/line=ln_/);
    await check(page, 'yesterday-one-line');

    step('People: each caller once');
    await page.getByRole('button', { name: 'People' }).click();
    const people = page.getByRole('list', { name: 'People who called' }).locator('li');
    await expect.poll(() => people.count()).toBe(1);
    expect(await people.first().textContent()).toMatch(/Nora Quill.*Bram.*Ada.*2 calls/);
    await page.getByText('1 call with the number withheld').waitFor();
    await check(page, 'people');
    await page.getByRole('button', { name: 'Conversations', exact: true }).click();
    await expect.poll(() => handled(page)).toEqual(['bram-2', 'bram-1', 'ada-1']);

    step('a call of a receptionist who is not selected opens, and Back finds the list as it was');
    const list = page.url();
    await rows(page).filter({ hasText: 'quote was on its way' }).getByRole('link').click();
    await page.locator('[data-call="bram-1"].call-detail').waitFor();
    expect(await page.locator('.call-by').textContent()).toContain('Bram');
    await page.getByText('I would like a call back about a project.').waitFor();
    await check(page, 'call');
    await page.getByRole('link', { name: '‹ Conversations' }).click();
    await expect.poll(() => handled(page)).toEqual(['bram-2', 'bram-1', 'ada-1']);
    expect(page.url()).toBe(list);

    step('a search for a number finds it, and the number is not in the address');
    await page.getByLabel('When').selectOption('any');
    await page.getByLabel('Phone line').selectOption('');
    await page.getByLabel('Search').fill('555 0118');
    await expect.poll(() => handled(page)).toEqual(['cleo-1', 'cleo-2']);
    expect(page.url()).not.toContain('0118');
    await page.getByLabel('Search').fill('');

    step('the chooser: another company, then one receptionist');
    await page.locator('.who-open').click();
    const chooser = page.getByRole('dialog', { name: 'Choose a company and a receptionist' });
    await chooser
      .getByRole('button', { name: /All 3|Everyone/ })
      .first()
      .waitFor();
    await page.waitForTimeout(400);
    await check(page, 'chooser');
    await chooser.getByRole('button', { name: 'Cleo, sales', exact: true }).click();
    await expect.poll(() => handled(page)).toEqual(['cleo-1', 'cleo-2']);
    await page.getByRole('heading', { level: 1, name: 'Conversations Cleo, sales' }).waitFor();
    expect(await rows(page).first().locator('.handled-by').count()).toBe(0);
    await page.locator('.who-open').click();
    await chooser.getByRole('button', { name: /^Second Desk/ }).click();
    await page.getByRole('heading', { name: 'Nobody has called yet' }).waitFor();
    await check(page, 'nobody-yet');

    step('an old address of a call finds who holds it');
    await page.goto(`${origin()}/ui/calls/ada-1`);
    await page.locator('[data-call="ada-1"].call-detail').waitFor();
    expect(page.url()).toContain('of=studio');
    await page.goto(`${origin()}/ui/calls/not-a-call`);
    await page.getByRole('heading', { name: 'Nobody here has this conversation' }).waitFor();
    await page.context().close();
  });

it('the row, the list and the chooser by keyboard alone', async () => {
  const page = await signIn(WIDE, 'reduce');
  const focused = () => page.evaluate(() => document.activeElement?.querySelector('.sr-only')?.textContent ?? '');
  const reach = async (target: Locator) => {
    for (let tab = 0; tab < 120; tab += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never reached ${target}`);
  };

  await page.keyboard.press('e');
  await expect.poll(async () => (await handled(page)).length).toBe(6);
  await page.keyboard.press('w');
  expect(await focused()).toBe('Everyone, 3 receptionists');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await focused()).toBe('Bram, screener');
  // The arrows only move the focus: the list is still everyone's.
  expect((await handled(page)).length).toBe(6);
  await page.keyboard.press('Enter');
  await expect.poll(() => handled(page)).toEqual(['bram-2', 'bram-1']);
  expect(await focused()).toBe('Bram, screener');
  // One Tab stop: the next Tab leaves the row.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.closest('.who-bar') === null)).toBe(true);

  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await page.keyboard.press('Enter');
  await page.locator('[data-call="bram-1"].call-detail').waitFor();

  await reach(page.locator('.company-open'));
  await page.keyboard.press('Enter');
  const box = page.getByRole('searchbox', { name: 'Find a company or a receptionist' });
  await expect.poll(() => box.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.type('cleo');
  await reach(page.getByRole('button', { name: 'Cleo, sales', exact: true }));
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  expect(await page.evaluate(() => document.activeElement?.classList.contains('company-open'))).toBe(true);
  await page.context().close();
});
