// PANT-2802: the capture-and-scrub tool, end to end in a real browser. A page that looks like a live
// Meet call (a real-looking name, an address, an avatar URL, a meeting code, scripts, a dial-in number)
// goes through scripts/meet-capture/capture.js as the operator would run it; the downloaded file passes
// the fixture check, `meet-fixtures import` takes it, and `meet-page.ts` reads it the way it read the
// live page. The same page unscrubbed fails the check on every count.
//
// The personal details below are made up and put together at run time, so this file holds none.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { capturePrejoin } from '../../../../../scripts/meet-capture/prejoin.mjs';
import { checkFixture } from '../../../../../scripts/meet-capture/rules.mjs';
import { meetControls, snapshot } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { acquireFixtureBrowser, MEET_LINK, releaseFixtureBrowser } from '../../support/meet-pages.js';

const TOP = fileURLToPath(new URL('../../../../../', import.meta.url));
const CAPTURE = readFileSync(join(TOP, 'scripts/meet-capture/capture.js'), 'utf8');

const HOST = ['Ardent', 'Quillfeather'].join(' ');
const GUEST = ['Bramwell', 'Oxenford'].join(' ');
const ADDRESS = ['ardent.q', ['corp', 'test'].join('.')].join('@');
const AVATAR = ['https:', '', ['lh3', 'googleusercontent', 'com'].join('.'), 'a', 'ACg8ocExample=s96-c'].join('/');
const CODE = ['qrs', 'tuvw', 'xyz'].join('-');
const DIAL = ['+1 555', '010', '0199'].join(' ');
const OPAQUE = 'c9f2a71be44d08c3a5e6f7b8d9c0a1b2';

const LIVE = `<!doctype html>
<html>
<head>
<title>Meet - ${CODE}</title>
<style>.gone { display: none } .nMcdL { display: block }</style>
<script>window.secret = '${OPAQUE}';</script>
</head>
<body data-meeting-code="${CODE}">
<div class="privateHook" data-extra="privateHook">Unlisted Name</div>
<div data-self-name="${HOST}" data-participant-id="spaces/${OPAQUE}/devices/42">
  <img src="${AVATAR}" alt="${HOST}">
  <a href="https://meet.google.com/${CODE}?authuser=1">${ADDRESS}</a>
</div>
<div class="gone"><button aria-label="Turn on captions">hidden toggle</button></div>
<div class="nMcdL"><span class="NWpY1d">${GUEST}</span><div class="ygicle">Hello, ${HOST}, is this the right call?</div></div>
<div class="nMcdL"><span class="NWpY1d">You</span><div class="ygicle">Yes. Dial in on ${DIAL} if the sound drops.</div></div>
<button aria-label="Admit ${GUEST}" onclick="void 0" style="color: red">Admit</button>
<button aria-label="Turn off captions">CC</button>
<button aria-label="People"><div class="uGOf1d">2</div></button>
<button aria-label="Leave call">Leave</button>
</body>
</html>`;

const PRIVATE = [HOST, 'Ardent', 'Quillfeather', GUEST, 'Bramwell', ADDRESS, 'googleusercontent', CODE, DIAL, OPAQUE];

let browser: Browser;
let scratch: string;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  browser = await acquireFixtureBrowser();
  scratch = mkdtempSync(join(tmpdir(), 'cardea-meet-capture-'));
});
afterAll(async () => {
  for (const context of contexts) await context.close();
  await releaseFixtureBrowser();
  rmSync(scratch, { recursive: true, force: true });
});

/** A page showing `html` at the Meet link, with every other request refused. */
async function show(html: string) {
  const context = await browser.newContext({ acceptDownloads: true });
  contexts.push(context);
  await context.route('**/*', (route) =>
    route.request().url() === MEET_LINK
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
      : route.abort(),
  );
  const page = await context.newPage();
  await page.goto(MEET_LINK, { waitUntil: 'domcontentloaded' });
  return page;
}

async function reading(page: Awaited<ReturnType<typeof show>>) {
  const c = meetControls(page);
  return {
    inCall: await c.hangup.isVisible(),
    captionsOn: await c.captionsOn.isVisible(),
    captionsOff: await c.captions.isVisible(),
    sample: await page.evaluate(snapshot),
  };
}

it('captures a live-looking Meet page into a fixture with nothing personal in it', async () => {
  const live = await show(LIVE);
  const before = await reading(live);
  expect(before).toMatchObject({ inCall: true, captionsOn: true, captionsOff: false });
  expect(before.sample.captions.map((row) => row.speaker)).toEqual([GUEST, 'You']);

  // As the operator runs it: paste the script, call cardeaCapture, get a download.
  await live.addScriptTag({ content: CAPTURE });
  const [download, result] = await Promise.all([
    live.waitForEvent('download'),
    live.evaluate(
      ([state, host]) =>
        (
          globalThis as unknown as {
            cardeaCapture(
              state: string,
              options: { names: Record<string, string> },
            ): { html: string; counts: Record<string, number> };
          }
        ).cardeaCapture(state as string, { names: { [host as string]: 'Example Host' } }),
      ['guests-waiting', HOST],
    ),
  ]);
  expect(download.suggestedFilename()).toBe('guests-waiting.html');
  const file = join(scratch, download.suggestedFilename());
  await download.saveAs(file);
  const html = readFileSync(file, 'utf8');
  expect(html).toBe(result.html);
  expect(html).not.toMatch(/privateHook|Unlisted Name|@|\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/i);

  // Nothing personal is left, and the tool counted what it replaced.
  for (const secret of PRIVATE) expect(html, secret).not.toContain(secret);
  expect(result.counts.names).toBeGreaterThanOrEqual(4);
  expect(result.counts.emails).toBeGreaterThanOrEqual(1);
  expect(result.counts.phones).toBeGreaterThanOrEqual(1);
  expect(html).toContain('aria-label="Admit Example Person"');
  expect(html).toMatch(
    /^<!-- cardea-meet-fixture \{"state":"guests-waiting","provenance":"recorded","captured":"\d{4}-\d{2}-\d{2}","tool":2\} -->\n/,
  );
  expect(checkFixture(html, { id: 'guests-waiting', dir: 'recorded' })).toEqual([]);

  // The import command takes it (into a scratch fixture directory, not the repository's).
  const out = execFileSync(process.execPath, [join(TOP, 'scripts/meet-fixtures.mjs'), 'import', file], {
    env: { ...process.env, CARDEA_MEET_FIXTURE_ROOT: join(scratch, 'fixtures') },
    encoding: 'utf8',
  });
  expect(out).toContain('recorded/guests-waiting.html');
  expect(readFileSync(join(scratch, 'fixtures', 'recorded', 'guests-waiting.html'), 'utf8')).toBe(html);

  // The joiner reads the fixture as it read the live page: same controls, same rows, placeholder names.
  const after = await reading(await show(html));
  expect(after).toMatchObject({ inCall: true, captionsOn: true, captionsOff: false });
  expect(after.sample.count).toBe(before.sample.count);
  expect(after.sample.captions.map((row) => row.speaker)).toEqual(['Example Person', 'You']);
  expect(after.sample.captions[0]?.text).toBe('Hello, Example Host, is this the right call?');
});

it('refuses the same page unscrubbed, and names every kind of leak', () => {
  const header =
    '<!-- cardea-meet-fixture {"state":"guests-waiting","provenance":"recorded","captured":"2026-01-01","tool":2} -->\n';
  const rules = new Set(checkFixture(header + LIVE, { id: 'guests-waiting', dir: 'recorded' }).map(({ rule }) => rule));
  for (const rule of [
    'code',
    'handler',
    'url-attribute',
    'url',
    'avatar-host',
    'opaque-id',
    'meeting-code',
    'email',
    'phone',
    'style',
    'name',
  ])
    expect(rules, rule).toContain(rule);

  // And the import command refuses it, writing nothing.
  const file = join(scratch, 'guests-waiting (1).html');
  execFileSync(process.execPath, [
    '-e',
    'require("node:fs").writeFileSync(process.argv[1], process.argv[2])',
    file,
    header + LIVE,
  ]);
  let status = 0;
  try {
    execFileSync(process.execPath, [join(TOP, 'scripts/meet-fixtures.mjs'), 'import', file], {
      env: { ...process.env, CARDEA_MEET_FIXTURE_ROOT: join(scratch, 'refused') },
      stdio: 'pipe',
    });
  } catch (error) {
    status = (error as { status: number }).status;
  }
  expect(status).toBe(1);
  expect(() => readFileSync(join(scratch, 'refused', 'recorded', 'guests-waiting.html'))).toThrow();
});

it('scrubs attribute-only names under Trusted Types enforcement', async () => {
  const body = `<div data-sender-name="Marlow">Marlow</div><span data-speaker-name="${GUEST}"></span><div data-participant-name="${HOST}"></div>`;
  const page = await show(
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'"><title>${CODE}</title>${body}`,
  );
  await page.evaluate(CAPTURE);
  const html = await page.evaluate<string>(`window.cardeaCapture('participant-joined', {download:false}).html`);
  const where = { id: 'participant-joined', dir: 'recorded' };
  for (const secret of [HOST, GUEST, CODE, 'Marlow']) expect(html).not.toContain(secret);
  expect(html).toContain('<title>Meet</title');
  expect(checkFixture(html, where)).toEqual([]);
  expect(checkFixture(body, where).filter(({ rule }) => rule === 'name')).toHaveLength(3);
});

it('rejects free text and unexpected attributes even outside marked name fields', () => {
  const header =
    '<!-- cardea-meet-fixture {"state":"join-now","provenance":"recorded","captured":"2026-01-01","tool":2} -->\n';
  const where = { id: 'join-now', dir: 'recorded' };
  expect(checkFixture(header + '<button>Join now</button>', where)).toEqual([]);
  for (const leak of [
    HOST,
    'marlow',
    ADDRESS,
    ADDRESS.replace('@', '&#64;'),
    CODE.toUpperCase(),
    AVATAR,
    '<span aria-label="Marlow"></span>',
    '<div data-extra="Marlow"></div>',
    '<!-- Marlow -->',
  ]) {
    expect(checkFixture(header + '<div>' + leak + '</div>', where).length).toBeGreaterThan(0);
  }
});

it('loses both caption rows when the selector hooks disappear', async () => {
  const page = await show(LIVE);
  expect((await reading(page)).sample.captions).toHaveLength(2);
  await page.evaluate("for (const row of document.querySelectorAll('.nMcdL')) row.className = 'changed'");
  expect((await reading(page)).sample.captions).toEqual([]);
});

it('reduces pre-join in the tab and refuses a different room even with the same control', async () => {
  const page = await show(`<button>Join now</button><p>${ADDRESS}</p>`);
  const html = await capturePrejoin(page, MEET_LINK, 'join-now');
  expect(html).toContain('Join now');
  expect(html).not.toContain(ADDRESS);
  await page.route(MEET_LINK, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script>history.replaceState(null, '', '/other')</script><button>Join now</button>`,
    }),
  );
  await expect(capturePrejoin(page, MEET_LINK, 'join-now')).rejects.toThrow('Capture rejected');
});

it('captures the visible microphone permission warning without clicking Join', async () => {
  const page = await show(`<div role="status">Microphone: Permission needed</div>
    <button onclick="document.body.textContent='joined'">Join now</button><p>${ADDRESS}</p>`);
  const html = await capturePrejoin(page, MEET_LINK, 'mic-permission-needed');
  expect(html).toContain('Microphone: Permission needed');
  expect(html).not.toContain(ADDRESS);
  expect(await page.getByRole('button', { name: 'Join now' }).isVisible()).toBe(true);
});
