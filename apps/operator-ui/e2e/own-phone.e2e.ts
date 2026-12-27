// Your own phone (PANT-3665), in a signed-in browser against the real service: a person gives their number and a
// code on the Phone line page, a fake Plivo rings and keys the code, and the card shows the phone as confirmed and
// then how a call went. No real call is placed.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots at 1280 and 390 px.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { carrier, PLIVO_NUMBER, plivoAnswers, plivoPost } from '../../receptionist/test/support/fake-plivo.js';
import { type FakeInstall, fakeInstall, SLUG } from '../../receptionist/test/support/fake-providers.js';

const MINE = '14155550188';
const CODE = '4711';
const shots = process.env.CARDEA_UI_E2E_SHOTS;

let browser: Browser;
let install: FakeInstall;
beforeAll(async () => {
  browser = await chromium.launch({
    args: ['--disable-gpu', '--mute-audio'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  install = fakeInstall();
});
afterAll(async () => {
  const last = browser?.contexts().at(-1)?.pages().at(-1);
  if (shots && last) await last.screenshot({ path: join(shots, 'zz-where-it-ended.png'), fullPage: true });
  await browser?.close();
  await install?.close();
  vi.unstubAllGlobals();
});

it('confirms a phone with a keyed code and shows how a call went', async () => {
  const fake = carrier();
  const must = async (...argv: string[]) => {
    const run = await install.run(argv, { isTerminal: true });
    expect(run.exitCode, run.err).toBe(0);
  };
  await must('init', '--answers', plivoAnswers(install));
  await must('settings', 'adapter', SLUG, 'stt', 'none', '--yes');
  await must('start');
  const started = install.started.at(-1);
  if (!started?.operatorUrl || !started.publicUrl) throw new Error('the service did not start');
  const publicUrl = started.publicUrl;
  /** What the phone company posts about the newest call; `CallUUID` names its one leg. */
  const post = (CallUUID: string, route: string, more: Record<string, string>) => {
    const dial = fake.dials.at(-1) ?? {};
    const path = new URL(dial.answer_url ?? '').pathname.replace(/operator$/, route);
    const RequestUUID = dial.request_uuid ?? '';
    return plivoPost(publicUrl, path, { CallUUID, RequestUUID, From: PLIVO_NUMBER, To: MINE, ...more });
  };

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(20_000);
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const ui = `${new URL(started.operatorUrl).origin}/ui`;
  await page.goto(`${ui}/`);
  // On the machine Cardea runs on, the page opens signed in (D133).
  await page.getByRole('link', { name: 'Phone numbers' }).waitFor();
  await page.goto(`${ui}/settings/phone`);
  const card = page.getByRole('region', { name: 'Your own phone' });
  await card.waitFor();
  const shoot = async (name: string) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await card.scrollIntoViewIfNeeded();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(wide, `${name} at ${width} px scrolls sideways`).toBeLessThanOrEqual(0);
      if (shots) await card.screenshot({ path: join(shots, `own-phone-${name}-${width}.png`) });
    }
  };
  await shoot('empty');

  await card.getByLabel(/^Your number/).fill('+1 (415) 555-0188');
  await card.getByLabel(/^A code of four digits/).fill(CODE);
  await card.getByRole('button', { name: 'Call me to confirm' }).click();
  await card.getByText('Your phone is ringing now.').waitFor();
  expect(fake.dials).toHaveLength(1);
  expect(fake.dials[0]?.to).toBe(MINE);
  const first = randomUUID();
  await post(first, 'operator', {});
  await post(first, 'operator-code', { Digits: CODE });
  await card.getByText('Your phone is confirmed.').waitFor();
  await card.getByText('Confirmed: •••• 88').waitFor();
  // No update was left yet: the card says so instead of offering a call.
  expect(await card.getByRole('button', { name: 'Call me now' }).isDisabled()).toBe(true);
  await shoot('confirmed');

  const { writeFileSync } = await import('node:fs');
  const file = join(install.scratch, 'update.yaml');
  writeFileSync(file, 'headline: The parser is nearly finished\ndone: []\nstuck: []\nnext: []\n');
  await must('operator-call', 'update', file);
  await page.reload();
  await card.getByRole('button', { name: 'Call me now' }).click();
  await card.getByText('Your phone is ringing now.').waitFor();
  expect(fake.dials).toHaveLength(2);
  await post(randomUUID(), 'operator', { HangupCause: 'NO_ANSWER' });
  await card.getByText('You did not answer.').waitFor();
  await shoot('not-answered');

  const seen = await page.content();
  for (const secret of [CODE, MINE]) expect(seen).not.toContain(secret);
  expect(problems).toEqual([]);
});
