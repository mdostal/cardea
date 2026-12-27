// Who answers the phone, in a real browser on a real service (PANT-3646): on "How it runs" the person chooses the
// agent at Retell, approves it right there, gives the key, picks a voice and one of the numbers already in the
// account, reads the three lines, and puts the agent on the number. A finished call then shows in Conversations as
// "Answered at Retell", and going back to Cardea says what was removed at Retell. The same walk runs at 1440 px and
// at 390 px with the mouse, and once more at 1440 px with the keyboard alone. Every request meant for Retell goes to
// the fake Retell server: fake keys and 555 numbers only, and no number is bought.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> [CARDEA_UI_E2E_SHOTS=<dir>] \
//     npx vitest run --config e2e/vitest.config.ts e2e/who-answers.e2e.ts
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RETELL_ID } from '../../receptionist/src/adapters/phone-agent/retell/settings.js';
import { SIGNATURE_HEADER } from '../../receptionist/src/adapters/phone-agent/retell/signature.js';
import { createLocalSecretBackend } from '../../receptionist/src/adapters/secrets-local.js';
import type { HomePath } from '../../receptionist/src/home/resolve.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import {
  FAKE_RETELL_KEY,
  FAKE_RETELL_NUMBER,
  type FakeRetell,
  retellEndedBody,
  retellFetchTo,
  retellSignature,
  startFakeRetell,
} from '../../receptionist/test/support/fake-retell.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';

const SHOTS = process.env.CARDEA_UI_E2E_SHOTS;
const axeSource = (createRequire(import.meta.url)('axe-core') as { source: string }).source;
const OTHER_NUMBER = '+15555550143';
const CALLER = '+15555550188';
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const step = (text: string) => process.stdout.write(`  - ${text}\n`);

let browser: Browser;
let phone: LivePhone;
let retell: FakeRetell;
const seen: string[] = [];

beforeAll(async () => {
  retell = await startFakeRetell({ numbers: [FAKE_RETELL_NUMBER, OTHER_NUMBER] });
  browser = await chromium.launch({
    args: ['--disable-gpu'],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ keyCheckFetch: retellFetchTo(retell), phoneAgentFetch: retellFetchTo(retell) });
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
  await retell?.close();
});

async function signIn(viewport: { width: number; height: number }): Promise<Page> {
  const page = await (await browser.newContext({ viewport, reducedMotion: 'reduce', bypassCSP: true })).newPage();
  page.setDefaultTimeout(20_000);
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/')) seen.push(await response.text().catch(() => ''));
  });
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor({ state: 'detached' });
  return page;
}

/** How one control is used: clicked, or reached with Tab and pressed, as someone without a mouse does. */
interface Hands {
  press(target: Locator, key?: 'Enter' | 'Space'): Promise<void>;
  pick(select: Locator, value: string): Promise<void>;
  /** Chooses a radio; Tab reaches the checked one of a group and the arrows move to the others. */
  choose(checked: Locator, target: Locator): Promise<void>;
}

const mouse: Hands = {
  press: (target) => target.click(),
  pick: async (select, value) => {
    await select.selectOption(value);
  },
  choose: (_checked, target) => target.click(),
};

function keyboard(page: Page): Hands {
  const reach = async (target: Locator) => {
    await target.waitFor();
    for (let tab = 0; tab < 200; tab += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) {
        // The focus is seen: an outline or a ring, never nothing (docs/operator-ui.md).
        const ring = await target.evaluate((element) => {
          const style = getComputedStyle(element);
          return (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') || style.boxShadow !== 'none';
        });
        expect(ring).toBe(true);
        return;
      }
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never reached ${target}`);
  };
  return {
    async press(target, key = 'Enter') {
      await reach(target);
      await page.keyboard.press(key);
    },
    async pick(select, value) {
      await reach(select);
      const values = await select
        .locator('option')
        .evaluateAll((all) => all.map((one) => (one as HTMLOptionElement).value));
      for (let turn = 0; turn < values.length && (await select.inputValue()) !== value; turn += 1) {
        await page.keyboard.press('ArrowDown');
      }
      expect(await select.inputValue()).toBe(value);
    },
    async choose(checked, target) {
      await reach(checked);
      for (let turn = 0; turn < 5 && !(await target.isChecked()); turn += 1) await page.keyboard.press('ArrowDown');
    },
  };
}

/** Text in the part that fails contrast, as axe sees it. */
async function contrastFailures(page: Page, part: string): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: axeSource });
  return page.evaluate(async (selector) => {
    const axe = (window as unknown as { axe: { run(o: unknown, c: unknown): Promise<{ violations: unknown[] }> } }).axe;
    const context = document.querySelector(selector) ?? document;
    const result = await axe.run(context, { runOnly: { type: 'rule', values: ['color-contrast'] } });
    return (result.violations as { nodes: { target: string[]; failureSummary: string }[] }[]).flatMap((v) =>
      v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary.split('\n').slice(1, 2).join('')}`),
    );
  }, part);
}

/** The page fits the window, nothing runs off to the side, and the part reads in both themes. */
async function fits(page: Page, name: string, part = 'section.who-answers'): Promise<void> {
  const size = page.viewportSize()?.width ?? 0;
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await contrastFailures(page, part), `contrast of ${name} at ${size} px, ${colorScheme}`).toEqual([]);
    if (SHOTS !== undefined) {
      await page.screenshot({ path: join(SHOTS, `${name}-${size}-${colorScheme}.png`), fullPage: true });
    }
  }
}

/** Opens a screen from the menu; on a phone the rarer screens are behind More in the bottom bar. */
async function go(page: Page, hands: Hands, screen: string): Promise<void> {
  const link = page.getByRole('link', { name: screen, exact: true }).first();
  await page.locator('nav').first().waitFor();
  if (!(await link.isVisible())) await hands.press(page.getByRole('button', { name: 'More', exact: true }));
  await hands.press(link);
}

async function openHowItRuns(page: Page, hands: Hands): Promise<Locator> {
  await go(page, hands, 'Settings');
  await hands.press(page.getByRole('link', { name: /^How it runs/ }).first());
  const part = page.locator('section.who-answers').first();
  await part.getByRole('radio').first().waitFor();
  return part;
}

/** Asks with the button, confirms if asked, and approves in place. */
async function askAndApprove(part: Locator, hands: Hands, button: string): Promise<void> {
  await hands.press(part.getByRole('button', { name: button, exact: true }));
  const confirm = part.getByRole('alertdialog', { name: 'Confirm' });
  const pending = part.locator('.pending-approval');
  await Promise.race([confirm.waitFor(), pending.waitFor()]);
  if (await confirm.isVisible()) await hands.press(confirm.getByRole('button', { name: 'Confirm' }));
  await pending.waitFor();
  expect(await pending.innerText()).toMatch(/Nothing changed yet/);
  await hands.press(pending.getByRole('button', { name: /^Approve/ }).first());
}

/** Retell says a call on the number ended, signed with the account's key, as the real service posts it. */
async function callEnds(agentId: string, callId: string): Promise<string> {
  const agent = retell.agents.get(agentId) as { webhook_url: string };
  const url = new URL(new URL(agent.webhook_url).pathname, phone.publicUrl).href;
  const now = Date.now();
  const body = retellEndedBody({
    call_id: callId,
    agent_id: agentId,
    from_number: CALLER,
    to_number: OTHER_NUMBER,
    start_timestamp: now - 90_000,
    end_timestamp: now,
    disconnection_reason: 'user_hangup',
    transcript_object: [
      { role: 'agent', content: 'Hello. This call is recorded and transcribed.' },
      { role: 'user', content: 'Please call me back about a shop sign.' },
    ],
  });
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: retellSignature(body, now) },
    body,
  });
  expect(response.status).toBeLessThan(300);
  // Cardea keeps it under an id of its own; the newest call answered at Retell is this one.
  let kept: string | undefined;
  for (let turn = 0; turn < 40 && kept === undefined; turn += 1) {
    const listed = await phone.api('calls.list', { slug: SLUG, limit: 20 });
    const calls = (listed.body.data?.calls ?? []) as { id: string; channel_id: string; ended_at: string }[];
    kept = calls.find((one) => one.channel_id === RETELL_ID && Date.parse(one.ended_at) === now)?.id;
    if (kept === undefined) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (kept === undefined) throw new Error('the finished call was not kept');
  return kept;
}

async function walk(page: Page, hands: Hands, run: { name: string; keyNeeded: boolean; callId: string }) {
  let part = await openHowItRuns(page, hands);
  // Cardea is the recommended default; each choice says what is better, worse, the price and who hears the call.
  expect(await part.getAttribute('data-now')).toBe('cardea');
  const cardea = part.getByRole('radio', { name: 'Cardea (recommended)' });
  const atRetell = part.getByRole('radio', { name: 'Phone agent run by Retell AI' });
  expect(await cardea.isChecked()).toBe(true);
  const text = await part.innerText();
  expect(text).toMatch(/\(recommended\)/);
  expect(text).toMatch(/About 10\.5 cents a minute/);
  expect(text).toMatch(/Retell AI hears every call/);
  await fits(page, `${run.name}-choices`);
  step(`${run.name}: Cardea is the default and both choices say price and who hears the call`);

  await hands.choose(cardea, atRetell);
  expect(await atRetell.isChecked()).toBe(true);
  await askAndApprove(part, hands, 'Ask to switch');
  await page.locator(`section.who-answers[data-now="${RETELL_ID}"]`).first().waitFor();
  part = page.locator('section.who-answers').first();
  step(`${run.name}: switching to Retell was asked and approved on the page`);

  if (run.keyNeeded) {
    const form = part.locator('form.adapter-key').first();
    await form.waitFor();
    expect(await form.getByRole('link', { name: /Where to get it/ }).count()).toBeGreaterThan(0);
    const box = form.locator('input[type=password]').first();
    if (hands === mouse) await box.fill(FAKE_RETELL_KEY);
    else {
      await hands.press(box, 'Space');
      await page.keyboard.type(FAKE_RETELL_KEY);
    }
    await hands.press(form.getByRole('button', { name: /^Save key/ }));
    await part.getByText(/Saved and checked/).waitFor();
    const store = createLocalSecretBackend({ home: phone.h.home as HomePath, env: {} });
    expect(await store.read(secretKey(SLUG, RETELL_ID, 'API_KEY'))).toBe(FAKE_RETELL_KEY);
    step(`${run.name}: the key was checked with the fake Retell and stored`);
  }

  const voice = part.getByLabel('2. The voice');
  const number = part.getByLabel('3. The number');
  await voice.waitFor();
  await hands.pick(voice, 'openai-Fake');
  await hands.pick(number, OTHER_NUMBER);
  const before = part.getByRole('note', { name: 'Before it takes calls' });
  const lines = await before.innerText();
  expect(lines).toMatch(/only gets your public facts/);
  expect(lines).toMatch(/safety check cannot step in/);
  expect(lines).toMatch(/records every call/);
  await fits(page, `${run.name}-before-publishing`);
  step(`${run.name}: a voice and a number were chosen, and the three lines are shown before the button`);

  await askAndApprove(part, hands, 'Ask to put it on the number');
  const tryIt = part.locator('.try-it');
  await tryIt.waitFor();
  expect(await tryIt.getByRole('link', { name: OTHER_NUMBER }).getAttribute('href')).toBe(`tel:${OTHER_NUMBER}`);
  const agentId = (await tryIt.getAttribute('data-published')) as string;
  expect(retell.numbers.get(OTHER_NUMBER)).toBe(agentId);
  expect((retell.agents.get(agentId) as { voice_id?: string }).voice_id).toBe('openai-Fake');
  await fits(page, `${run.name}-try-it`);
  step(`${run.name}: published, and "Try it on" shows ${OTHER_NUMBER}`);

  // A finished call shows in Conversations like any other, answered at Retell.
  const kept = await callEnds(agentId, run.callId);
  await go(page, hands, 'Conversations');
  const row = page.locator(`li.call-row[data-call="${kept}"]`).first();
  for (let turn = 0; turn < 20 && !(await row.isVisible()); turn += 1) {
    await page.waitForTimeout(500);
    await page.reload();
  }
  await row.waitFor();
  expect(await row.innerText()).toMatch(/Answered at Retell/);
  await fits(page, `${run.name}-conversations`, 'main');
  step(`${run.name}: the finished call is in Conversations, "Answered at Retell"`);

  // Going back to Cardea takes the agent off the number, deletes it at Retell and says so.
  part = await openHowItRuns(page, hands);
  await part.locator('.try-it').waitFor();
  await askAndApprove(part, hands, 'Go back to Cardea');
  const report = part.locator('.went-back');
  await report.waitFor();
  expect(await report.innerText()).toMatch(
    new RegExp(`Cardea answers again\\. The agent ${agentId} was taken off \\${OTHER_NUMBER} and deleted at Retell AI`),
  );
  await page.locator('section.who-answers[data-now="cardea"]').first().waitFor();
  expect(retell.numbers.get(OTHER_NUMBER)).toBeUndefined();
  expect(retell.agents.has(agentId)).toBe(false);
  await fits(page, `${run.name}-went-back`);
  step(`${run.name}: went back to Cardea; the agent was taken off the number and deleted at Retell`);
}

it('chooses Retell, publishes, shows a finished call and goes back, at 1440 px with the mouse', async () => {
  const page = await signIn(WIDE);
  await walk(page, mouse, { name: 'wide', keyNeeded: true, callId: 'call_wide_1' });
  await page.context().close();
});

it('does the same at 390 px', async () => {
  const page = await signIn(NARROW);
  await walk(page, mouse, { name: 'narrow', keyNeeded: false, callId: 'call_narrow_1' });
  await page.context().close();
});

it('does the same with the keyboard alone', async () => {
  const page = await signIn(WIDE);
  await walk(page, keyboard(page), { name: 'keys', keyNeeded: false, callId: 'call_keys_1' });
  await page.context().close();
});

it('never shows the key: not in an answer, on a page or in a log', () => {
  const everywhere = [...seen, phone.h.logged()].join('\n');
  expect(everywhere).not.toContain(FAKE_RETELL_KEY);
});
