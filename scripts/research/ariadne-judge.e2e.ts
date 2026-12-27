// The Ariadne judge (PANT-2703, S11.22): a test install with invented data, a browser signed in as the operator,
// and Ariadne mapping and measuring the operator UI at desktop and phone sizes. Run it with
// `scripts/research/ariadne-judge`, which says what it needs; this file is the part that needs Vitest.
//
// Nothing here reaches a network: the carrier, the tunnel and the model are the fakes of the receptionist's test
// support, the service listens on loopback ports of its own, and the crawler only ever reaches that origin.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, expect, it } from 'vitest';
import { operations } from '../../apps/receptionist/src/operations/index.js';
import { pairingCode } from '../../apps/receptionist/test/support/browser-session.js';
import { waitFor } from '../../apps/receptionist/test/support/fake-carrier-net.js';
import { SLUG } from '../../apps/receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone, sayAll, until } from '../../apps/receptionist/test/support/live-phone.js';
import {
  type ContrastResult,
  crawlConfig,
  EXTRA_SCREENS,
  liveCrawlConfig,
  type Phase,
  PRIORITIES,
  SIZES,
  STARTS,
  type Start,
  summarize,
  TOUCH,
  type ViewportRun,
  type Walk,
} from './ariadne-judge-lib.mjs';

const scratch = process.env.ARIADNE_JUDGE_SCRATCH ?? '';
const ariadne = process.env.ARIADNE_DIR ?? '';
const out = process.env.ARIADNE_JUDGE_OUT ?? '';
const hold = process.env.ARIADNE_JUDGE_HOLD === '1';
const screensOnly = process.env.ARIADNE_JUDGE_SCREENS_ONLY === '1';
const viewports = (process.env.ARIADNE_JUDGE_VIEWPORTS ?? 'desktop,mobile').split(',');

const say = (text: string) => process.stdout.write(`ariadne-judge: ${text}\n`);
/** Every operation that changes nothing, so that no screen is mapped in the error state of a blocked read. */
const reads = operations.operations.filter((op) => !op.mutates).map((op) => op.name);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// What a wizard step asks to be typed: the assistant's name and the business. The short name fills itself from them,
// and Next pressed before it arrives is refused for an empty one. Returns the labels typed into.
const TYPED: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Assistant's name/, 'Robin'],
  [/^Business or personal name/, 'Front Desk'],
];
async function fillStep(page: Page): Promise<string[]> {
  const form = page.locator('form.step-form');
  await form.locator('#step-title').waitFor({ timeout: 10_000 });
  const labels: string[] = [];
  for (const [label, value] of TYPED) {
    const box = form.getByLabel(label);
    if ((await box.count()) !== 1 || (await box.inputValue()) !== '') continue;
    await box.fill(value);
    labels.push(label.source.slice(1));
  }
  const short = form.getByLabel(/^Short name/);
  if ((await short.count()) === 1) await expect.poll(() => short.inputValue(), { timeout: 5000 }).not.toBe('');
  return labels;
}
let phone: LivePhone | undefined;
const closers: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  for (const close of closers.reverse()) await close();
  // The crawler presses "Search" and "Check for a new version" too. The test install stops every such connection;
  // here that is a line in the log, not a failure of the measurement.
  const tried = phone?.h.outbound.splice(0) ?? [];
  if (tried.length > 0)
    console.log(`ariadne-judge: stopped ${tried.length} connections to ${[...new Set(tried)].join(', ')}`);
  await phone?.close();
});

/** Runs one Ariadne command in its own checkout, through its host-rule wrapper, and returns what it printed. */
function runAriadne(args: string[], lock: string, log: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(join(ariadne, 'scripts/env.sh'), ['npx', 'tsx', 'src/cli.ts', ...args], {
      cwd: ariadne,
      env: { ...process.env, ARIADNE_RUNS: join(scratch, 'runs'), ARIADNE_LOCK: lock, CARDEA_TEST: undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    const keep = (chunk: Buffer) => {
      text += chunk.toString();
      writeFileSync(log, chunk, { flag: 'a' });
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(text) : reject(new Error(`ariadne ${args[0]} exited ${code}:\n${text.slice(-2000)}`)),
    );
  });
}

const CALLER_LINES = [
  'Hello, this is Alex Example.',
  'Is the studio free on Thursday?',
  'We are planning a spring catalogue.',
  'It would be about forty pages.',
  'The deadline is in March.',
  'Could someone call me back today?',
  'I have worked with a studio before.',
  'Our budget is set already.',
  'The photos are ready.',
  'We need help with the layout.',
  'A short meeting would be enough.',
  'The printer is booked for April.',
  'We want a matte finish.',
  'There are three product lines.',
  'Each line has its own colours.',
  'The cover needs a new photo.',
  'We can send the copy next week.',
  'The last catalogue was too long.',
  'Our team is small.',
  'I can come to the studio.',
  'Mornings suit me best.',
  'I will wait for your call.',
];
const REPLIES = ['Noted.', 'Thank you.', 'I see.', 'Understood.', 'Good to know.', 'All right.'];
const TOPICS = ['the dates', 'the catalogue', 'the pages', 'the deadline', 'the call back'];

/**
 * One live call for the live phase: a caller who says a new line every twelve seconds, so neither the silence
 * limit nor the repeat guard ends it. The safety limits of a phone call still end it after five minutes, which
 * is longer than the live crawl.
 */
async function startALiveCall(p: LivePhone): Promise<() => Promise<void>> {
  const replies = REPLIES.flatMap((reply) => TOPICS.map((topic) => `${reply} About ${topic}.`));
  p.h.script([
    { say: 'Hello, you have reached Example Studio. How can I help?', action: null },
    ...replies.map((say) => ({ say, action: null })),
  ]);
  const call = await p.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  let stopped = false;
  const talking = (async () => {
    for (const line of CALLER_LINES) {
      if (stopped || !relay.isOpen()) break;
      relay.say(line);
      for (let wait = 0; wait < 12 && !stopped && relay.isOpen(); wait += 1) await sleep(1000);
    }
  })();
  await until(async () => (await p.live()).length > 0, 30_000);
  return async () => {
    stopped = true;
    await talking;
    if (relay.isOpen()) relay.hangUp();
    await call.sessionEnded().catch(() => {});
  };
}

/** A change that waits for the terminal (D41). One expires after fifteen minutes; a crawl takes longer. */
async function askForAnApproval(p: LivePhone): Promise<void> {
  const asked = await p.api('settings.install.set', { key: 'public_base_url', value: 'https://studio.example.com' });
  expect(asked.status).toBe(202);
}

/** Keeps a change waiting for approval for as long as the run goes on, so no screen changes under the crawler. */
function keepAnApprovalWaiting(p: LivePhone): () => void {
  const timer = setInterval(() => void askForAnApproval(p).catch(() => {}), 5 * 60_000);
  return () => clearInterval(timer);
}

/** Invented data for every screen the five flows pass through. Every name and number is fictional. */
async function seed(p: LivePhone): Promise<void> {
  // A finished call that left a message.
  p.h.script([
    { say: 'Hello, you have reached Example Studio. Who is calling?', action: null },
    {
      say: 'Thank you. I will pass your message on.',
      action: {
        type: 'take_message',
        message: {
          callerName: 'Riley Sample',
          callbackNumber: '+15555550101',
          note: 'Would like a quote for the spring catalogue.',
        },
      },
    },
  ]);
  const first = await p.carrier.call();
  const relay = await first.connect();
  await sayAll(relay, ['Hello, this is Riley Sample.', 'Please ask them to call me back about the catalogue.']);
  await until(async () => (await p.api('messages.list', { slug: SLUG })).body.data?.messages?.length > 0);
  say('seeded a message');

  await askForAnApproval(p);
  closers.push(keepAnApprovalWaiting(p));
  say('seeded a pending approval');

  // The operator's event type, set at the terminal as a person would, and a held booking request.
  const set = await p.h.run(['settings', 'set', SLUG, 'booking.event_type', '101'], {
    confirm: true,
    isTerminal: true,
  });
  say(`settings set booking.event_type: exit ${set.exitCode}${set.err ? `: ${set.err.trim()}` : ''}`);
  const start = new Date(Date.now() + 2 * 24 * 3600_000);
  start.setUTCHours(10, 0, 0, 0);
  const booked = await p.api('booking.create', {
    slug: SLUG,
    title: 'Portfolio review',
    start: start.toISOString(),
    attendees: [{ name: 'Sam Example', email: 'sam@example.com' }],
  });
  say(`booking.create answered ${booked.status}${booked.status >= 400 ? `: ${booked.body.error?.message}` : ''}`);
}

/** Signs in through the real sign-in screen with a code from `cardea ui pair`, staying signed in. */
async function signIn(browser: Browser, p: LivePhone, statePath: string): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${new URL(p.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(p.h.home, '--name', 'Ariadne judge'));
  await page.getByLabel(/stay signed in/i).check();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('navigation').first().waitFor();
  await context.storageState({ path: statePath });
  await context.close();
}

/** axe-core from Ariadne's own install: the rule its contrast pass runs. */
function axeSource(): string {
  return readFileSync(join(ariadne, 'node_modules/axe-core/axe.min.js'), 'utf8');
}

/**
 * The quickest way on from a wizard step, as an operator in a hurry would press: Skip to review where there is one,
 * else the step's own skip button ("Skip for now", "Use the recommended set"), else its main button.
 */
async function onward(page: Page) {
  const form = page.locator('form.step-form');
  const review = form.getByRole('button', { name: 'Skip to review' });
  const skip = form.locator('.actions .btn-secondary').filter({ hasNotText: /^(Back|Skip to review)$/ });
  if (await review.count()) return review;
  if (await skip.count()) return skip.first();
  return form.locator('button[type="submit"]');
}

// Skip to review can make several wizard.next requests before the screen changes.
async function waitForStepChange(page: Page, title: string) {
  await expect
    .poll(
      async () => {
        if (await page.getByRole('button', { name: /^Create/ }).count()) return true;
        const [next] = await page.locator('form.step-form #step-title').allTextContents();
        return next !== undefined && next.trim() !== title;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** The screens a click opens on the same address, which a load of the address alone never shows. */
const OPENED: Array<{ name: string; phase: Phase; path: string; open(page: Page): Promise<void> }> = [
  {
    name: 'take over confirmation',
    phase: 'live',
    path: '/ui/live',
    async open(page) {
      await page.getByRole('region', { name: 'Call controls' }).getByRole('button', { name: 'Take over' }).click();
      await page.getByRole('alertdialog').waitFor();
    },
  },
  {
    name: 'new meeting form',
    phase: 'main',
    path: '/ui/calendar',
    async open(page) {
      await page.getByRole('button', { name: 'New meeting' }).click({ timeout: 10_000 });
      await page.getByRole('form', { name: 'New meeting' }).waitFor();
    },
  },
  {
    name: 'wizard review',
    phase: 'main',
    path: '/ui/settings/setup',
    async open(page) {
      for (let i = 0; i < 40; i += 1) {
        if (await page.getByRole('button', { name: /^Create/ }).count()) return;
        await fillStep(page);
        const title = ((await page.locator('form.step-form #step-title').textContent()) ?? '').trim();
        await (await onward(page)).click({ timeout: 10_000 });
        await waitForStepChange(page, title);
      }
    },
  },
];

/**
 * Contrast in light and dark, with the rule Ariadne's contrast pass runs (axe `color-contrast`, WCAG 2 AA). That
 * pass sends GET requests only, and every read of the operator API is a POST, so it would audit each screen's
 * error state; this one loads each crawled address in a signed-in browser that may send the same reads.
 */
const THEMES = ['light', 'dark'] as const;

/** A signed-in browser at one size and theme, as the contrast checks load it. */
function themed(browser: Browser, statePath: string, size: string, theme: (typeof THEMES)[number]) {
  return browser.newContext({
    storageState: statePath,
    viewport: SIZES[size as keyof typeof SIZES],
    colorScheme: theme,
    reducedMotion: 'reduce',
    bypassCSP: true,
    hasTouch: size !== 'desktop',
  });
}

/** axe's `color-contrast` rule on the page as it is: the failing elements, the first ten kept. */
async function axeContrast(page: Page): Promise<Pick<ContrastResult, 'failures' | 'nodes'>> {
  await page.evaluate(axeSource());
  // A string runs in the page, so this file needs no DOM types.
  const found = (await page.evaluate(
    "window.axe.run(document, { runOnly: ['color-contrast'], resultTypes: ['violations'] })",
  )) as { violations: Array<{ nodes: Array<{ target: string[]; any: Array<{ data: unknown }> }> }> };
  const nodes = found.violations.flatMap((v) => v.nodes);
  return {
    failures: nodes.length,
    nodes: nodes.slice(0, 10).map((node) => ({ target: node.target.join(' '), data: node.any[0]?.data ?? null })),
  };
}

/** Where the pictures go, for the persona panel; one per screen and size, in light, the whole page. */
const shotsDir = () => join(out || join(scratch, 'out'), 'screens');

async function picture(page: Page, size: string, theme: string, screen: string): Promise<void> {
  const name = screen
    .replace(/^\/ui\//, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '');
  mkdirSync(shotsDir(), { recursive: true });
  await page.screenshot({ path: join(shotsDir(), `${size}-${theme}-${name}.png`), fullPage: true });
}

/** Screens wider than the window, by size: a page that scrolls sideways is a fault of its own. */
const sideways: string[] = [];

async function contrast(
  browser: Browser,
  origin: string,
  statePath: string,
  paths: string[],
  phase: Phase,
  sizes: string[] = viewports,
) {
  const results: ContrastResult[] = [];
  for (const size of sizes) {
    for (const theme of THEMES) {
      const context = await themed(browser, statePath, size, theme);
      const page = await context.newPage();
      const audit = async (screen: string) => {
        const extra = (await page.evaluate(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        )) as number;
        if (extra > 1 && theme === 'light') sideways.push(`${size} ${screen}: ${extra} px too wide`);
        await picture(page, size, theme, screen);
        results.push({ phase, size, theme, screen, ...(await axeContrast(page)) });
      };
      for (const path of paths) {
        await page.goto(`${origin}${path}`);
        await sleep(1200);
        await audit(path);
      }
      for (const opened of OPENED.filter((item) => item.phase === phase)) {
        await page.goto(`${origin}${opened.path}`);
        await sleep(1200);
        try {
          await opened.open(page);
          await sleep(500);
          await audit(`${opened.path} (${opened.name})`);
        } catch (error) {
          results.push({
            phase,
            size,
            theme,
            screen: `${opened.path} (${opened.name})`,
            failures: -1,
            nodes: [],
            error: String(error).slice(0, 200),
          });
        }
      }
      await context.close();
    }
  }
  return results;
}

/**
 * The call banner, which shows on a screen that is open when a call comes in (not on one loaded after): Messages
 * is opened in light and dark first, then the call starts, and each is checked once the banner is up. Returns the
 * results and the call's hang-up.
 */
async function bannerContrast(
  browser: Browser,
  origin: string,
  statePath: string,
  size: string,
  startCall: () => Promise<() => Promise<void>>,
): Promise<{ results: ContrastResult[]; endCall: () => Promise<void> }> {
  const screen = '/ui/messages (call banner)';
  const open = await Promise.all(
    THEMES.map(async (theme) => {
      const context = await themed(browser, statePath, size, theme);
      const page = await context.newPage();
      await page.goto(`${origin}/ui/messages`);
      return { theme, context, page };
    }),
  );
  await sleep(1500);
  const endCall = await startCall();
  const results: ContrastResult[] = [];
  for (const { theme, context, page } of open) {
    try {
      await page.locator('.call-alert').first().waitFor({ timeout: 30_000 });
      await sleep(500);
      results.push({ phase: 'live', size, theme, screen, ...(await axeContrast(page)) });
    } catch (error) {
      results.push({ phase: 'live', size, theme, screen, failures: -1, nodes: [], error: String(error).slice(0, 200) });
    }
    await context.close();
  }
  return { results, endCall };
}

/**
 * The first press that opens a screen from the main navigation: its link, or on a phone, More when the screen is in
 * More's sheet (PANT-2739); `inSheet` is the link in the sheet, pressed after More.
 */
async function navPress(page: Page, screen: string) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  const link = nav.getByRole('link', { name: new RegExp(`^${screen}\\b`) });
  if (await link.count()) return { target: link.first(), press: `link "${screen}"`, inSheet: null };
  return {
    target: nav.getByRole('button', { name: 'More' }),
    press: 'button "More"',
    inSheet: page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: new RegExp(`^${screen}\\b`) }),
  };
}

/**
 * Where each flow starts, at one size (PANT-2739): from the live panel, each flow's first press, its box, whether it
 * is on screen (wholly inside the window, and a press at its centre lands on it) and whether it is at least TOUCH px
 * each way. Nothing is pressed. The call's Take over is measured in the live phase, the screens in the main phase.
 */
async function measureStarts(
  browser: Browser,
  origin: string,
  statePath: string,
  size: string,
  phase: Phase,
): Promise<Start[]> {
  const viewport = SIZES[size as keyof typeof SIZES];
  const context = await browser.newContext({
    storageState: statePath,
    viewport,
    hasTouch: size !== 'desktop',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const starts: Start[] = [];
  await page.goto(`${origin}/ui/live`);
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
  await sleep(1500);
  for (const start of STARTS.filter((item) => (phase === 'live') === Boolean(item.control))) {
    let press = start.control ? `button "${start.control}"` : `link "${start.screen}"`;
    try {
      let target: ReturnType<Page['locator']>;
      if (start.control) {
        target = page.getByRole('region', { name: 'Call controls' }).getByRole('button', { name: start.control });
        await target.waitFor({ timeout: 20_000 });
      } else {
        const first = await navPress(page, start.screen ?? '');
        target = first.target;
        press = first.press;
      }
      const box = await target.boundingBox();
      if (!box) throw new Error('no box: not shown');
      const inside =
        box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
      // A string runs in the page, so this file needs no DOM types. Off the window, elementFromPoint finds nothing.
      const hit = (await page.evaluate(
        `(() => { const el = document.elementFromPoint(${box.x + box.width / 2}, ${box.y + box.height / 2}); const c = el && el.closest('a, button'); return c ? c.textContent.trim() : null; })()`,
      )) as string | null;
      const name = start.control ?? (press.startsWith('button') ? 'More' : (start.screen ?? ''));
      const lands = hit?.startsWith(name) === true;
      const reason = !inside
        ? `outside the ${viewport.width} × ${viewport.height} window`
        : lands
          ? null
          : `a press at its centre lands on ${hit === null ? 'nothing' : `"${hit.slice(0, 40)}"`}`;
      starts.push({
        flow: start.flow,
        size,
        phase,
        press,
        box,
        onScreen: inside && lands,
        bigEnough: box.width >= TOUCH && box.height >= TOUCH,
        reason,
      });
    } catch (error) {
      const reason = (error as Error).message.split('\n')[0] ?? 'failed';
      starts.push({ flow: start.flow, size, phase, press, box: null, onScreen: false, bigEnough: false, reason });
    }
  }
  await context.close();
  return starts;
}

/**
 * Finishing the wizard, walked by script, since Ariadne reaches only the wizard's first step (its replay repeats
 * the press that found a step but not what was typed before it, and the first step needs a name). From the
 * live panel: Settings, Add another receptionist, fill in the identity, then on each step the
 * quickest way on (Skip to review where there is one, else the step's own skip button, else its main button) until
 * the review's Create, which is counted and not pressed. Counted as Ariadne counts a flow: steps
 * are the presses plus the final one, typing the fields filled, screens the distinct addresses.
 */
async function walkTheWizard(browser: Browser, origin: string, statePath: string): Promise<Walk[]> {
  const walks: Walk[] = [];
  for (const size of viewports) {
    const context = await browser.newContext({
      storageState: statePath,
      viewport: SIZES[size as keyof typeof SIZES],
      hasTouch: size !== 'desktop',
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const path: string[] = [];
    const routes = new Set<string>();
    const wizardSteps: string[] = [];
    let typed = 0;
    let reason: string | null = null;
    const press = async (target: ReturnType<Page['locator']>, label: string) => {
      await target.click({ timeout: 10_000 });
      path.push(`click ${label}`);
      await sleep(700);
      routes.add(new URL(page.url()).pathname);
    };
    try {
      await page.goto(`${origin}/ui/live`);
      await sleep(1500);
      routes.add('/ui/live');
      // On a phone, Settings is in More's sheet (PANT-2739).
      const settings = await navPress(page, 'Settings');
      await press(settings.target, settings.press);
      if (settings.inSheet) await press(settings.inSheet, 'link "Settings"');
      await press(page.getByRole('link', { name: 'Add another receptionist' }), 'link "Add another receptionist"');
      for (let i = 0; i < 40 && reason === null; i += 1) {
        const create = page.getByRole('button', { name: /^Create/ });
        if (await create.count()) {
          path.push('click button "Create" (not pressed)');
          break;
        }
        const form = page.locator('form.step-form');
        const title = ((await form.locator('#step-title').textContent()) ?? '').trim();
        wizardSteps.push(title);
        for (const label of await fillStep(page)) {
          path.push(`type in textbox "${label}"`);
          typed += 1;
        }
        const chosen = await onward(page);
        if (await chosen.isDisabled()) reason = `step "${title}" waits for something only the terminal gives`;
        else {
          await press(chosen, `button "${((await chosen.textContent()) ?? '').trim()}"`);
          await waitForStepChange(page, title);
        }
      }
    } catch (error) {
      reason = (error as Error).message.split('\n')[0] ?? 'failed';
    }
    await context.close();
    const found = reason === null && path.at(-1)?.startsWith('click button "Create"') === true;
    const clicks = path.filter((step) => step.startsWith('click ')).length;
    walks.push({
      name: 'finish the wizard',
      size,
      found,
      reason: found ? null : (reason ?? 'no review within forty steps'),
      steps: clicks,
      clicks,
      typingFields: typed,
      screens: routes.size,
      wizardSteps,
      path,
    });
  }
  return walks;
}

/**
 * Taking over the live call, walked by script at one size, for where Ariadne's crawl does not reach the sheet's
 * last press: Take over on the panel, then Take over in the sheet, counted when the panel offers Release; then
 * Release, so the call goes back to Cardea (not counted).
 */
async function walkTheTakeOver(browser: Browser, origin: string, statePath: string, size: string): Promise<Walk> {
  const context = await browser.newContext({
    storageState: statePath,
    viewport: SIZES[size as keyof typeof SIZES],
    hasTouch: size !== 'desktop',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const path: string[] = [];
  let reason: string | null = null;
  try {
    await page.goto(`${origin}/ui/live`);
    await sleep(1500);
    const bar = page.getByRole('region', { name: 'Call controls' });
    await bar.getByRole('button', { name: 'Take over' }).click({ timeout: 10_000 });
    path.push('click button "Take over"');
    const sheet = page.getByRole('alertdialog', { name: 'Take over this call?' });
    await sheet.getByRole('button', { name: 'Take over' }).click({ timeout: 10_000 });
    path.push('click button "Take over" (in the sheet)');
    await bar.getByRole('button', { name: 'Release' }).waitFor({ timeout: 20_000 });
    await bar.getByRole('button', { name: 'Release' }).click({ timeout: 10_000 });
    await bar.getByRole('button', { name: 'Release' }).waitFor({ state: 'detached', timeout: 20_000 });
  } catch (error) {
    reason = (error as Error).message.split('\n')[0] ?? 'failed';
  }
  await context.close();
  return {
    name: 'take over a live call',
    size,
    found: reason === null,
    reason,
    steps: path.length,
    clicks: path.length,
    typingFields: 0,
    screens: 1,
    wizardSteps: [],
    path,
  };
}

/** Every address in the menu, read from the app's own list of screens, and the pages inside them. */
function operatorScreens(): string[] {
  const source = readFileSync(new URL('../../apps/operator-ui/src/app/routes.tsx', import.meta.url), 'utf8');
  const listed = [...source.matchAll(/\{ path: '(\/[a-z-]+)', (?:pattern|label)/g)].map((match) => `/ui${match[1]}`);
  return [...new Set([...listed, ...EXTRA_SCREENS])];
}

/** The contrast failures and the screens that scroll sideways, as they are found. */
function writeChecked(checked: ContrastResult[]): void {
  const target = out || join(scratch, 'out');
  mkdirSync(target, { recursive: true });
  const failing = checked.filter((result) => result.failures !== 0);
  writeFileSync(
    join(target, 'screens.json'),
    `${JSON.stringify({ screens: checked.length, failing, sideways }, null, 2)}\n`,
  );
  say(`${checked.length} screens checked, ${failing.length} with contrast failures, ${sideways.length} too wide`);
}

it('maps and measures the operator UI', async () => {
  expect(scratch.startsWith('/'), 'ARIADNE_JUDGE_SCRATCH').toBe(true);
  expect(existsSync(join(ariadne, 'scripts/env.sh')), 'ARIADNE_DIR').toBe(true);
  mkdirSync(scratch, { recursive: true });

  // The crawler asks the operator API far more often than a person, so the install's own limit is raised
  // (the test install sees only the env it is given, not this process's).
  phone = await livePhone({ env: { CARDEA_API_RATE_LIMIT: '100000' } });
  const origin = new URL(phone.operatorUrl).origin;
  say(`test install at ${origin}`);
  await seed(phone);

  const browser = await chromium.launch({ executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined });
  closers.push(() => browser.close());
  const statePath = join(scratch, 'operator-state.json');
  await signIn(browser, phone, statePath);
  say('signed in as the operator');

  const configPath = join(scratch, 'cardea-operator.json');
  writeFileSync(configPath, `${JSON.stringify(crawlConfig({ origin, statePath, reads }), null, 2)}\n`);
  const liveConfigPath = join(scratch, 'cardea-operator-live.json');
  writeFileSync(liveConfigPath, `${JSON.stringify(liveCrawlConfig({ origin, statePath, reads }), null, 2)}\n`);
  if (hold) {
    // The install stays up with an invented call in progress (a new one when the phone limits end the last).
    const stop = join(scratch, 'stop');
    say(`holding with a call in progress; configs ${configPath} and ${liveConfigPath}; touch ${stop} to stop`);
    const held = phone;
    while (!existsSync(stop)) {
      const endCall = await startALiveCall(held);
      for (let waited = 0; waited < 270 && !existsSync(stop); waited += 2) await sleep(2000);
      await endCall();
    }
    return;
  }

  const menu = operatorScreens();
  if (screensOnly) {
    // Pictures, contrast and width of every screen without Ariadne's crawl: a quick look between two passes.
    writeChecked(await contrast(browser, origin, statePath, menu, 'main'));
    return;
  }

  /** One crawl per size, side by side (each its own crawl set and lock), then Ariadne's digest of each. */
  const crawl = async (phase: Phase, config: string, extra: string[], sizes = viewports): Promise<ViewportRun[]> => {
    const before = new Set(readdirSync(join(scratch, 'runs'), { withFileTypes: false }).map(String));
    await Promise.all(
      sizes.map((size) =>
        runAriadne(
          ['crawl', '--config', config, '--viewport', size, ...extra],
          join(scratch, `${phase}-${size}.lock`),
          join(scratch, `crawl-${phase}-${size}.log`),
        ),
      ),
    );
    const runs: ViewportRun[] = [];
    for (const id of readdirSync(join(scratch, 'runs')).filter((name) => !before.has(name))) {
      const run = join(scratch, 'runs', id);
      if (!existsSync(join(run, 'graph.json'))) continue;
      const size = viewports.find((name) => id.includes(`-${name}-`)) ?? id;
      await runAriadne(
        ['digest', '--config', config, run, '--md', join(run, 'digest.md')],
        join(scratch, `${phase}-${size}.lock`),
        join(scratch, `digest-${phase}-${size}.log`),
      );
      runs.push({
        phase,
        size,
        graph: JSON.parse(readFileSync(join(run, 'graph.json'), 'utf8')),
        measures: JSON.parse(readFileSync(join(run, 'measures.json'), 'utf8')),
      });
    }
    return runs;
  };
  mkdirSync(join(scratch, 'runs'), { recursive: true });

  // The whole UI, with nothing changing under the crawler: no call comes in while it maps.
  say(`crawling every screen at ${viewports.join(' and ')}; logs in ${scratch}`);
  const runs = await crawl(
    'main',
    configPath,
    PRIORITIES.flatMap((rule) => ['--priority', rule]),
  );
  const paths = [
    ...new Set([
      ...menu,
      ...runs.flatMap((run) =>
        (run.graph.states as Array<{ entryUrl: string | null }>)
          .map((state) => state.entryUrl)
          .filter((url): url is string => typeof url === 'string' && url.startsWith(origin))
          .map((url) => new URL(url).pathname),
      ),
    ]),
  ].sort();
  say(`crawled and digested ${paths.length} addresses; checking contrast`);
  const checked = await contrast(browser, origin, statePath, paths, 'main');
  const starts: Start[] = [];
  for (const size of viewports) starts.push(...(await measureStarts(browser, origin, statePath, size, 'main')));
  const walks = await walkTheWizard(browser, origin, statePath);
  for (const walk of walks)
    say(`walked the wizard at ${walk.size}: ${walk.found ? `${walk.steps} steps` : `not finished, ${walk.reason}`}`);

  // The live panel with a call in progress: one call per size, since the crawl may take the call over. First the
  // call banner (on a screen open when the call comes in), then the panel and its Take over sheet, then the crawl.
  const live = phone;
  for (const size of viewports) {
    const banner = await bannerContrast(browser, origin, statePath, size, () => startALiveCall(live));
    checked.push(...banner.results);
    say(`a call is live; checking and crawling the live panel at ${size}`);
    checked.push(...(await contrast(browser, origin, statePath, ['/ui/live'], 'live', [size])));
    starts.push(...(await measureStarts(browser, origin, statePath, size, 'live')));
    const taken = await walkTheTakeOver(browser, origin, statePath, size);
    walks.push(taken);
    say(`took the call over at ${size} by script: ${taken.found ? `${taken.steps} steps` : `failed, ${taken.reason}`}`);
    runs.push(...(await crawl('live', liveConfigPath, [], [size])));
    await banner.endCall();
  }

  writeChecked(checked);
  const target = out || join(scratch, 'out');
  mkdirSync(target, { recursive: true });
  for (const [name, text] of Object.entries(summarize(runs, checked, { origin, walks, starts })))
    writeFileSync(join(target, name), text);
  say(`wrote the map and the numbers to ${target}`);
});
