// Cardea in Google Meet's side panel (PANT-4315) in Chromium against the real service: a stand-in for
// https://meet.google.com frames the page, and a stand-in for Google's kit tells the meeting's code. Nothing goes to
// Google; a real meeting is the live check `google-meet-side-panel`.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
//   CARDEA_UI_E2E_SHOTS=<folder> also leaves screenshots at the width of the panel.
import { join } from 'node:path';
import { type Browser, chromium, type FrameLocator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listPasses, MEET_KIT, setProjectNumber, withdrawPass } from '../../receptionist/src/panel/passes.js';
import { meetingsHome } from '../../receptionist/test/operations/meetings-home.js';
import { signInBrowser } from '../../receptionist/test/support/browser-session.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';

const KIT = `window.meet = { addon: { createAddonSession: async ({ cloudProjectNumber }) => ({
  createSidePanelClient: async () => ({ getMeetingInfo: async () => ({ meetingCode: 'abc-defg-hij', cloudProjectNumber }) }),
}) } };`;
const shots = process.env.CARDEA_UI_E2E_SHOTS;

let browser: Browser;
let home: Awaited<ReturnType<typeof meetingsHome>>;
beforeAll(async () => {
  browser = await chromium.launch({
    // The stand-in for Google Meet is a public site framing a private address: Chrome asks the person about that, and
    // a browser without a window cannot be asked.
    args: [
      '--disable-gpu',
      '--mute-audio',
      '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests',
    ],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  home = await meetingsHome();
});
afterAll(async () => {
  await browser?.close();
  await home?.close();
});

it('opens in Google Meet after a code, in no other site, and shows a code again when withdrawn', async () => {
  await home.start();
  const operatorUrl = home.started.at(-1)?.operatorUrl ?? '';
  const { origin } = new URL(operatorUrl);
  setProjectNumber(home.home, '123456789012');

  const context = await browser.newContext({ viewport: { width: 360, height: 720 } });
  const asked: string[] = [];
  const site = (host: string, page: string) =>
    context.route(`https://${host}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Stand-in</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe src="${origin}${page}"></iframe>`,
      }),
    );
  await context.route('https://www.gstatic.com/**', (route) => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: KIT });
  });
  await site('meet.google.com', '/meet-panel?meet_sdk=example');
  await site('elsewhere.example.com', '/meet-panel');

  const open = async (url: string): Promise<[Page, FrameLocator]> => {
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(url);
    return [page, page.frameLocator('iframe')];
  };

  // Opened by itself it says where it belongs, and nothing is loaded from Google.
  const alone = await context.newPage();
  await alone.goto(`${origin}/meet-panel`);
  await alone.getByText('This page belongs in Google Meet.').waitFor();
  expect(asked).toEqual([]);

  // Another site gets an empty frame.
  const [other] = await open('https://elsewhere.example.com/');
  await expect.poll(() => other.frames().at(-1)?.url()).toMatch(/^chrome-error:/);
  expect(asked).toEqual([]);

  const problems: string[] = [];
  const [meet, panel] = await open('https://meet.google.com/abc-defg-hij');
  meet.on('pageerror', (error) => problems.push(error.message));
  meet.on('console', (line) => {
    if (/content security policy/i.test(line.text())) problems.push(line.text());
  });
  const code = panel.locator('#code');
  await expect.poll(() => code.textContent()).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect(asked).toEqual([MEET_KIT]);
  expect(await panel.getByRole('button', { name: 'Take notes now' }).isVisible()).toBe(false);
  if (shots) await meet.screenshot({ path: join(shots, 'meet-panel-code.png') });

  // Nothing in the page, Google's script included, carries it to another address.
  const frame = meet.frames().find((one) => one.url().startsWith(origin));
  await frame?.evaluate(() => {
    location.href = 'https://elsewhere.example.com/?taken=1';
  });
  await meet.waitForTimeout(500);
  expect(frame?.url()).toContain('/meet-panel');

  const person = await signInBrowser({ operatorUrl, h: home });
  const approved = await fetch(`${origin}/api/v1/ui/panel`, {
    method: 'POST',
    headers: person.headers,
    body: JSON.stringify({ code: await code.textContent(), receptionist: SLUG }),
  });
  expect(approved.status).toBe(200);
  await panel.getByText('Cardea is not in this meeting.').waitFor();
  await panel.getByRole('button', { name: 'Take notes now' }).waitFor();
  if (shots) await meet.screenshot({ path: join(shots, 'meet-panel-open.png') });

  const [pass] = listPasses(home.home, SLUG);
  expect(withdrawPass(home.home, SLUG, pass?.id ?? '')).toBe(true);
  await panel.getByText('This browser is not approved yet.').waitFor();
  expect(await panel.getByRole('button', { name: 'Take notes now' }).isVisible()).toBe(false);
  expect(problems).toEqual([]);
});
