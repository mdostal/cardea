#!/usr/bin/env node
// The live check `pwa-on-a-phone` (S12.15, docs/live-checks.yaml): the phone path of
// apps/operator-ui/e2e/phone-path.e2e.ts on a real Android phone, on the operator's tailnet, with the real push
// service. It drives the phone's Chrome through its DevTools port, forwarded over adb, and the operator's own
// running install. In order:
//   1. the operator address the wizard set opens on the phone as a secure context and an installable app;
//   2. `cardea ui pair` runs at a real terminal (Python's `pty`) and its code signs the phone in;
//   3. the app subscribes to push (the operator allows notifications on the phone when Chrome asks);
//   4. a change asked over the operator API waits for approval; its push reaches the phone through the real push
//      service with only `{kind, id}`, and the operator's tap on the notification opens that approval;
//   5. the operator calls the receptionist and asks for the operator, and leaves the handover notification
//      unopened; after `handover.wait_seconds` the receptionist offers to take a message and the handover ends
//      `message_taken`. This step needs `handover.ring` set to `app`.
// It prints each step and ends `live phone path: PASS <commit> <date>`; that output in a pull request is what
// moves the ledger entry, never this script. It writes nothing to the ledger.
//
// Usage: node scripts/live-phone-path.mjs <slug> [--home <dir>] [--adb-port <port>]
//   Before: `npm run build`; `cardea start` running for the install (CARDEA_PORT as it runs with); the phone
//   on adb (`adb devices` lists it, USB debugging on) with Chrome open, and on the same tailnet.
// The pending change it asks for is refused afterwards with `cardea refuse <id>`, which it prints.
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = resolve(ROOT, 'apps/receptionist/dist');
const MAIN = resolve(DIST, 'cli/main.js');
const CODE = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/;
const MESSAGE_LINE = /could not take your call just now\. I can take a message instead\./;

const say = (line) => process.stdout.write(`live phone path: ${line}\n`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const fail = (line) => {
  say(`FAIL: ${line}`);
  process.exit(1);
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { home: { type: 'string' }, 'adb-port': { type: 'string', default: '9222' } },
});
const slug = positionals[0];
if (slug === undefined) fail('usage: node scripts/live-phone-path.mjs <slug> [--home <dir>] [--adb-port <port>]');
const env = { ...process.env, ...(values.home ? { CARDEA_HOME: values.home } : {}) };
const adbPort = Number(values['adb-port']);

/** `cardea <args>` on the install, as JSON. */
function cardea(...args) {
  const run = spawnSync(process.execPath, [MAIN, ...args, '--json'], { env, encoding: 'utf8' });
  if (run.status !== 0) fail(`cardea ${args.join(' ')}: ${run.stderr || run.stdout}`);
  return JSON.parse(run.stdout);
}

/** Runs `argv` at a real terminal (Python's `pty`, isolated with `-I`), and gives what the terminal showed. */
function atTerminal(argv) {
  const script = 'import os,pty,sys\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
  return new Promise((done, reject) => {
    const child = spawn('python3', ['-I', '-c', script, ...argv], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => out.push(chunk));
    child.stdin.end();
    child.on('error', reject);
    child.on('close', (code) => {
      const shown = Buffer.concat(out).toString('utf8');
      if (code === 0) done(shown);
      else reject(new Error(`exited ${code}: ${shown}`));
    });
  });
}

async function until(check, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(500);
  }
  fail(`timed out waiting for ${what}`);
}

const ask = async (line) => {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  await terminal.question(`live phone path: ${line} Press Enter when done. `);
  terminal.close();
};

const load = (path) => import(pathToFileURL(resolve(DIST, path)).href);
const { readOperatorToken } = await load('home/token.js');
const { resolveHome } = await load('home/resolve.js');
const operatorUrl = `http://127.0.0.1:${env.CARDEA_PORT || '8752'}`;
const home = resolveHome({ flag: values.home, env });
const bearer = readOperatorToken(home).reveal();
async function api(name, input) {
  const response = await fetch(`${operatorUrl}/api/v1/operations/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return { status: response.status, body: await response.json() };
}

// 1. The operator address the wizard set, on the phone.
const address = (await api('operator_address.get', {})).body.data;
if (address?.provider === 'none' || !address?.url?.startsWith('https://')) {
  fail('the install has no https operator address; set one in the wizard (cardea setup) first');
}
const origin = new URL(address.url).origin;
say(`1. the operator address ${origin} (${address.provider}) on the phone`);
const forwarded = spawnSync('adb', ['forward', `tcp:${adbPort}`, 'localabstract:chrome_devtools_remote'], {
  encoding: 'utf8',
});
if (forwarded.status !== 0) fail(`adb forward: ${forwarded.stderr || forwarded.error?.message}`);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${adbPort}`);
const pending = [];
try {
  const context = browser.contexts()[0];
  if (context === undefined) fail('Chrome on the phone has no browsing context');
  const page = await context.newPage();
  await page.goto(`${origin}/ui/`);
  if (!(await page.evaluate(() => window.isSecureContext))) fail('the address is not a secure context on the phone');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  if (installabilityErrors.length > 0) fail(`not installable: ${JSON.stringify(installabilityErrors)}`);
  say('1. passed: a secure context, installable, its service worker in control');

  // 2. A code from a real terminal signs the phone in.
  const shown = await atTerminal([process.execPath, MAIN, 'ui', 'pair']);
  if (!shown.includes(`${origin}/ui/`)) fail(`cardea ui pair did not show the phone address: ${shown}`);
  const code = CODE.exec(shown)?.[1];
  if (code === undefined) fail(`no pairing code at the terminal: ${shown}`);
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).tap();
  await page.getByRole('combobox').first().waitFor();
  say('2. passed: signed in with the code cardea ui pair showed at a terminal');

  // 3. Push on, through the real push service.
  await page.goto(`${origin}/ui/devices`);
  await page.getByRole('button', { name: 'Turn push on' }).tap();
  say('3. allow notifications on the phone if Chrome asks');
  await page.getByText('Notifications on').waitFor({ timeout: 120_000 });
  say('3. passed: subscribed to push');

  // 4. An approval's push carries only {kind, id}, and a tap on it opens that approval.
  const worker = context.serviceWorkers().find((w) => w.url().startsWith(`${origin}/ui/`));
  if (worker === undefined) fail('no service worker for the app on the phone');
  await worker.evaluate(() => {
    globalThis.cardeaPushes = [];
    self.addEventListener('push', (event) => globalThis.cardeaPushes.push(event.data?.text() ?? ''));
  });
  const pushes = () => worker.evaluate(() => globalThis.cardeaPushes);
  const asked = await api('settings.install.set', { key: 'public_base_url', value: 'https://reception.example.test' });
  const approvalId = asked.body?.data?.pending_approval?.id;
  if (asked.status !== 202 || approvalId === undefined) fail(`no pending approval: ${JSON.stringify(asked.body)}`);
  pending.push(approvalId);
  await until(async () => (await pushes()).length > 0, 120_000, 'the approval push on the phone');
  const body = JSON.parse((await pushes())[0]);
  if (
    JSON.stringify(Object.keys(body).sort()) !== '["id","kind"]' ||
    body.kind !== 'approval' ||
    body.id !== approvalId
  ) {
    fail(`the approval push carried ${JSON.stringify(body)}`);
  }
  say('4. the approval push reached the phone as {kind, id}; tap its notification on the phone');
  const target = `${origin}/ui/approvals/${encodeURIComponent(approvalId)}`;
  await until(() => context.pages().some((p) => p.url() === target), 120_000, 'the approval screen');
  const opened = context.pages().find((p) => p.url() === target);
  await opened.locator(`[data-approval-id="${approvalId}"][aria-current="true"]`).waitFor();
  say('4. passed: the notification opened that approval');

  // 5. An unopened handover push falls back to taking a message.
  const settings = cardea('settings', 'show', slug).settings;
  if (settings.find((row) => row.setting === 'handover.ring')?.value !== 'app')
    fail(`callers are put through to the phone; first run: cardea settings set ${slug} handover.ring app`);
  const stored = settings.find((row) => row.setting === 'handover.wait_seconds');
  const waitSeconds = Number(stored?.value ?? 20);
  const before = (await pushes()).length;
  await ask(
    `5. call ${slug} and ask for the operator. Leave the handover notification unopened; after about ${waitSeconds} s` +
      ' the receptionist offers to take a message: leave one and hang up.',
  );
  const handover = (await pushes()).slice(before).map((text) => JSON.parse(text));
  const push = handover.find((p) => p.kind === 'handover');
  if (push === undefined || Object.keys(push).length !== 2)
    fail(`no handover push as {kind, id}: ${JSON.stringify(handover)}`);
  const events = await api('calls.events', { slug, session_id: push.id, limit: 500 });
  const states = (events.body?.data?.events ?? []).filter((e) => e.type === 'handover.state').map((e) => e.data.state);
  if (JSON.stringify(states) !== '["waiting","message_taken"]') fail(`the handover went ${JSON.stringify(states)}`);
  const heard = JSON.stringify(events.body?.untrusted ?? {}) + JSON.stringify(events.body?.data ?? {});
  if (!MESSAGE_LINE.test(heard)) say('5. note: the message line is not in the events; confirm you heard it');
  say('5. passed: the handover push went unopened and the receptionist took a message');

  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  say(`PASS ${commit} ${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}`);
} finally {
  await browser.close().catch(() => undefined);
  spawnSync('adb', ['forward', '--remove', `tcp:${adbPort}`]);
  for (const id of pending) say(`refuse the change it asked for at a terminal: cardea refuse ${id}`);
}
