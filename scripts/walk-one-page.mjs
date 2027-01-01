#!/usr/bin/env node
// Real-browser walk of One Cardea (s51-walk): three fresh companies on loopback with test stand-ins,
// the real `cardea door serve` in the foreground (no systemd, no Tailscale), and headless muted
// Chromium at desktop (1440x900) and phone (390x844) widths.
//
// Run `npm run build` first, then:
//   CARDEA_WALK_SHOTS=/path/to/shots node scripts/walk-one-page.mjs
//
// Optional environment variables:
//   CARDEA_WALK_ROOT   folder for homes/config/profile (cleaned on exit unless CARDEA_WALK_KEEP=1)
//   CARDEA_WALK_SHOTS  folder to write PNG screenshots into
//   CARDEA_UI_E2E_CHROMIUM  path to Chromium binary (defaults to Playwright's installed browser)

import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';
import { createPairing, formatCode } from '../apps/receptionist/dist/control/ui/pairing.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI = join(ROOT, 'apps/receptionist/dist/cli/main.js');
const HOST = '127.0.0.1';
const SLUG = 'desk';
const START_TIMEOUT_MS = 30_000;
const USUAL_REFUSAL = "Open this company's own page on the computer Cardea runs on for this.";

const COMPANIES = [
  {
    key: 'studio',
    name: 'Example Studio',
    blurb: 'Brand identity and print design.',
    note: 'Marigold press check on Friday.',
    voice: true,
  },
  {
    key: 'garden',
    name: 'Example Garden',
    blurb: 'Seasonal planting and stone paths.',
    note: 'Juniper hedge trim in April.',
    voice: false,
  },
  {
    key: 'bakery',
    name: 'Example Bakery',
    blurb: 'Sourdough loaves and morning buns.',
    note: 'Cardamom knots at seven.',
    voice: false,
  },
];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen({ host: HOST, port: 0 }, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Loopback OpenAI-compatible chat completions stub. */
async function startModelServer() {
  let id = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('connection', 'close');
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    const body = JSON.parse(await readBody(req));
    const fields = body.response_format?.json_schema?.schema?.properties;
    let content;
    if (body.response_format === undefined) {
      content = 'ok';
    } else if (fields?.summary !== undefined) {
      content = JSON.stringify({ summary: 'The caller spoke with the receptionist.' });
    } else if (fields?.changes !== undefined) {
      content = JSON.stringify({ changes: [] });
    } else {
      const reply = { say: 'Hello from Example Studio, how can I help you today?', action: null, facts: {} };
      content = JSON.stringify(
        fields?.pitch !== undefined
          ? { pitch: false, ...reply }
          : fields?.brings !== undefined
            ? { brings: 'work', ...reply }
            : reply,
      );
    }
    id += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `chatcmpl-walk-${id}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? 'walk-model',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
    );
  });
  await new Promise((r, j) => {
    server.once('error', j);
    server.listen({ host: HOST, port: 0 }, r);
  });
  const port = server.address().port;
  return {
    url: `http://${HOST}:${port}`,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** Combined loopback fake for generativelanguage.googleapis.com: Live STT WebSocket + SSE PCM TTS. */
async function startFakeGoogleServer() {
  const pcm24k = Buffer.alloc(24_000 * 2 * 0.25); // 250 ms of 24 kHz 16-bit mono tone
  for (let i = 0; i < pcm24k.length / 2; i++) {
    pcm24k.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 24_000) * 8000), i * 2);
  }
  const pcmBase64 = pcm24k.toString('base64');

  const server = createServer(async (req, res) => {
    res.setHeader('connection', 'close');
    if (req.method === 'POST' && req.url?.includes(':streamGenerateContent')) {
      await readBody(req);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const payload = JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcmBase64 } }],
            },
          },
        ],
      });
      res.write(`data: ${payload}\n\n`);
      res.end();
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      let replied = false;
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.setup) {
          ws.send(JSON.stringify({ setupComplete: {} }));
          return;
        }
        if (msg.realtimeInput?.audio && !replied) {
          replied = true;
          const line = 'Hello from the walk';
          ws.send(JSON.stringify({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_START' } }));
          ws.send(JSON.stringify({ serverContent: { interimInputTranscription: { text: 'Hello' } } }));
          ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: line } } }));
          ws.send(JSON.stringify({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_END' } }));
        }
      });
    });
  });

  await new Promise((r, j) => {
    server.once('error', j);
    server.listen({ host: HOST, port: 0 }, r);
  });
  const port = server.address().port;
  return {
    url: `http://${HOST}:${port}`,
    close: () =>
      new Promise((r) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const name of ['CARDEA_PUBLIC_PORT', 'CARDEA_PUBLIC_HOST', 'CARDEA_PUBLIC_BASE_URL', 'CARDEA_TEST']) {
    delete env[name];
  }
  return env;
}

function runCli(env, ...args) {
  return new Promise((resolveOut, rejectOut) => {
    execFile(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) {
        rejectOut(
          new Error(`cardea ${args.join(' ')} exited ${error.code ?? 1}\nstdout: ${stdout}\nstderr: ${stderr}`),
        );
        return;
      }
      resolveOut(stdout);
    });
  });
}

async function waitHealthy(url, child, label, getErr) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    check(child.exitCode === null, `${label} exited early (${child.exitCode}): ${getErr()}`);
    try {
      const res = await fetch(`${url}/health`);
      if (res.status === 200) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${label} did not answer /health within ${START_TIMEOUT_MS} ms: ${getErr()}`);
}

async function spawnService(env, args, port, label) {
  let out = '';
  let err = '';
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const exited = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  const url = `http://${HOST}:${port}`;
  await waitHealthy(url, child, label, () => err.trim() || out.trim());
  return {
    child,
    url,
    port,
    output: () => out,
    errors: () => err,
    async stop(timeoutMs = 15_000) {
      if (child.exitCode !== null) return { durationMs: 0, code: child.exitCode, signal: child.signalCode };
      const started = performance.now();
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, timeoutMs);
      const end = await exited;
      clearTimeout(timer);
      return { durationMs: Math.round(performance.now() - started), ...end };
    },
  };
}

async function waitFor(fn, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError}` : ''}`);
}

async function main() {
  check(existsSync(CLI), `${CLI} is missing; run npm run build first`);
  const startedAll = performance.now();
  const ownedRoot = !process.env.CARDEA_WALK_ROOT;
  const runRoot = process.env.CARDEA_WALK_ROOT
    ? resolve(process.env.CARDEA_WALK_ROOT)
    : mkdtempSync(join(tmpdir(), 'cardea-walk-'));
  mkdirSync(runRoot, { recursive: true });
  const shotsDir = process.env.CARDEA_WALK_SHOTS ? resolve(process.env.CARDEA_WALK_SHOTS) : undefined;
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  const configDir = join(runRoot, 'config');
  const doorDir = join(configDir, 'cardea', 'door');
  const profileDir = join(runRoot, 'desktop-profile');
  rmSync(profileDir, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
  mkdirSync(configDir, { recursive: true });

  const shot = async (page, name) => {
    if (!shotsDir) return;
    await page.screenshot({ path: join(shotsDir, name), fullPage: false });
  };

  const services = [];
  const closers = [];
  let doorProc;
  let desktopContext;
  let phoneBrowser;

  const log = (msg) => console.log(`[walk +${((performance.now() - startedAll) / 1000).toFixed(1)}s] ${msg}`);

  try {
    // 1. Stand-in servers
    const model = await startModelServer();
    closers.push(() => model.close());
    const google = await startFakeGoogleServer();
    closers.push(() => google.close());
    const packPath = join(runRoot, 'pack.json');
    writeFileSync(packPath, JSON.stringify({ v: 1, hosts: { 'generativelanguage.googleapis.com': google.url } }));
    log(`stand-ins ready (model ${model.url}, google ${google.url})`);

    // 2. Init & start 3 fresh companies (in parallel)
    const companies = await Promise.all(
      COMPANIES.map(async (spec) => {
        const home = join(runRoot, `company-${spec.key}`);
        rmSync(home, { recursive: true, force: true });
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'cardea-test-home'), '');
        const port = await freePort();
        const answers = join(runRoot, `answers-${spec.key}.yaml`);
        writeFileSync(
          answers,
          [
            `slug: ${SLUG}`,
            `brand: "${spec.name}"`,
            `blurb: "${spec.blurb}"`,
            `adapters.llm: llm.openai-compatible`,
            `llm.openai-compatible.baseUrl: "${model.url}/v1"`,
            `llm.openai-compatible.model: llama3.2`,
            `screening.fit_criteria: Interested in services`,
            `forward.number: "+442079460123"`,
            `forward.label: Front desk`,
            `recording.audio_default: false`,
            `reach.phone: false`,
            `reach.browser_voice: false`,
          ].join('\n') + '\n',
          { mode: 0o600 },
        );
        const env = cleanEnv({
          CARDEA_HOME: home,
          CARDEA_HOST: HOST,
          CARDEA_PORT: String(port),
          CARDEA_TEST_PACK: packPath,
          XDG_CONFIG_HOME: configDir,
        });
        await runCli(env, 'setup', '--answers', answers);
        if (spec.voice) {
          appendFileSync(join(home, 'secrets.env'), 'CARDEA_SECRET__DESK__STT_PGOOGLE__API_KEY=walk-google-key\n');
        }
        const kbPath = join(home, 'receptionists', SLUG, 'knowledge.md');
        writeFileSync(kbPath, `# ${spec.name}\n\n${spec.note}\n`, 'utf8');
        const proc = await spawnService(env, ['start'], port, spec.name);
        services.push(proc);
        const opToken = readFileSync(join(home, 'secrets.env'), 'utf8').match(/^CARDEA_OPERATOR_TOKEN=(.+)$/m)?.[1];
        check(opToken, `${spec.name} missing operator token`);
        log(`started ${spec.name} on ${proc.url}`);
        return { ...spec, home, port, env, proc, opToken };
      }),
    );

    // Create a waiting operator_address.set approval in Example Studio via its own operator API.
    const studio = companies[0];
    const pendingRes = await fetch(`${studio.proc.url}/api/v1/operations/operator_address.set`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${studio.opToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'tailscale' }),
    });
    const pendingJson = await pendingRes.json();
    const pendingAddressId = pendingJson?.data?.pending_approval?.id;
    check(
      pendingRes.status === 202 && typeof pendingAddressId === 'string',
      `expected pending approval for operator_address.set, got ${pendingRes.status} ${JSON.stringify(pendingJson)}`,
    );
    log(`queued waiting operator_address.set approval ${pendingAddressId} in ${studio.name}`);

    // 3. Add all 3 companies to the door and start `cardea door serve`
    const doorPort = await freePort();
    const doorEnv = cleanEnv({
      XDG_CONFIG_HOME: configDir,
      CARDEA_DOOR_PORT: String(doorPort),
    });
    for (const c of companies) {
      await runCli(doorEnv, 'door', 'add', c.home);
    }
    const listOut = await runCli(doorEnv, 'door', 'list');
    for (const c of companies) {
      check(listOut.includes(c.name) && listOut.includes('running'), `door list missing ${c.name}: ${listOut}`);
    }
    doorProc = await spawnService(doorEnv, ['door', 'serve'], doorPort, 'cardea door serve');
    const doorUrl = doorProc.url;
    log(`started cardea door serve on ${doorUrl}`);

    // Mint a one-time pairing code for Desktop (only one active code exists at a time).
    const doorCodeDesktop = formatCode(createPairing(doorDir, { receptionists: [], name: 'Desktop walk' }));

    const launchArgs = ['--disable-gpu', '--mute-audio'];
    const executablePath = process.env.CARDEA_UI_E2E_CHROMIUM || undefined;

    // 4. Desktop browser walk (persistent context so we can restart the browser)
    desktopContext = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
      args: launchArgs,
      executablePath,
    });
    const page = desktopContext.pages()[0] ?? (await desktopContext.newPage());
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
    page.on('response', async (res) => {
      if (res.status() >= 400) {
        const text = await res.text().catch(() => '');
        log(`HTTP ${res.status()} ${res.request().method()} ${res.url()} -> ${text.slice(0, 200)}`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') log(`console.error: ${msg.text()}`);
    });

    await page.goto(`${doorUrl}/ui/`);
    await page.getByLabel('Pairing code').waitFor();
    await shot(page, '01-desktop-signin.png');

    // One code signs in for all three companies
    await page.getByLabel('Pairing code').fill(doorCodeDesktop);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/\/ui\/c\/[a-z0-9]{12}\/home/, { timeout: 10_000 }).catch(async (err) => {
      log(
        `after sign-in url=${page.url()} text=${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`,
      );
      throw err;
    });
    const firstTag = new URL(page.url()).pathname.split('/')[3];
    await page.getByText('Example Studio').first().waitFor();
    await page.locator('.who-open').getByText('Front desk').waitFor();
    const homeBody = await page.locator('body').innerText();
    check(!homeBody.includes('Example Garden') && !homeBody.includes('Example Bakery'), 'home leaked another company');
    await shot(page, '02-desktop-studio-home.png');

    // Check company menu has all 3 companies and no forbidden words
    await page.locator('.who-open').click();
    await page.locator('dialog [data-company]').first().waitFor();
    const menuItems = await page
      .locator('dialog [data-company]')
      .evaluateAll((els) =>
        els.map((el) => ({ tag: el.getAttribute('data-company'), text: el.textContent?.trim() ?? '' })),
      );
    check(menuItems.length === 3, `expected 3 companies in menu, got ${JSON.stringify(menuItems)}`);
    const tagByName = Object.fromEntries(
      COMPANIES.map((c) => {
        const match = menuItems.find((m) => m.text.includes(c.name));
        check(match, `menu missing ${c.name}: ${JSON.stringify(menuItems)}`);
        return [c.key, match.tag];
      }),
    );
    check(tagByName.studio === firstTag, 'first landed company should be Example Studio');
    const dialogText = (await page.locator('dialog').innerText()).toLowerCase();
    for (const forbidden of ['door', 'install', 'tag']) {
      check(
        !new RegExp(`\\b${forbidden}\\b`).test(dialogText),
        `menu contains forbidden word "${forbidden}": ${dialogText}`,
      );
    }
    await shot(page, '03-desktop-menu.png');
    await page.keyboard.press('Escape');
    log('desktop signed in with one code; all three companies visible in menu');

    // Same part of the app + swap back and forth
    await page.goto(`${doorUrl}/ui/c/${tagByName.studio}/knowledge`);
    await page.locator('#main h1').first().waitFor();
    await page.evaluate(() => {
      window.__walkLoadMarker = true;
    });

    const swapTo = async (key) => {
      await page.locator('.who-open').click();
      await page.locator(`dialog [data-company="${tagByName[key]}"]`).click();
      await page.waitForURL(new RegExp(`/ui/c/${tagByName[key]}/knowledge`));
      await page.locator('#main h1').first().waitFor();
    };

    await swapTo('garden');
    check(await page.evaluate(() => !('__walkLoadMarker' in window)), 'swap did not perform a fresh page load');
    await page.getByText('Example Garden').first().waitFor();
    await page.locator('.who-open').getByText('Front desk').waitFor();
    await swapTo('bakery');
    await page.getByText('Example Bakery').first().waitFor();
    await page.locator('.who-open').getByText('Front desk').waitFor();
    await shot(page, '04-desktop-bakery-knowledge.png');
    await swapTo('studio');
    await page.getByText('Example Studio').first().waitFor();
    log('swapped Studio -> Garden -> Bakery -> Studio on /knowledge without re-entering code');

    // Browser Back returns to previous companies at same screen
    await page.goBack();
    await page.waitForURL(new RegExp(`/ui/c/${tagByName.bakery}/knowledge`));
    await page.getByText('Example Bakery').first().waitFor();
    await page.goBack();
    await page.waitForURL(new RegExp(`/ui/c/${tagByName.garden}/knowledge`));
    await page.getByText('Example Garden').first().waitFor();
    await page.goBack();
    await page.waitForURL(new RegExp(`/ui/c/${tagByName.studio}/knowledge`));
    await page.getByText('Example Studio').first().waitFor();
    log('Back walked cleanly Bakery -> Garden -> Studio');

    // Waiting operator_address.set approval refused through the door (UI + direct API)
    const desktopSession = await page.evaluate(() => JSON.parse(localStorage.getItem('cardea.door.session') ?? 'null'));
    check(desktopSession?.token, 'desktop localStorage missing cardea.door.session');
    const directApprove = await fetch(`${doorUrl}/ui/c/${tagByName.studio}/api/v1/ui/approval`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${desktopSession.token}`,
        origin: doorUrl,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: pendingAddressId, decision: 'approve' }),
    });
    const directApproveBody = await directApprove.json();
    check(
      directApprove.status === 403 &&
        directApproveBody?.error?.code === 'not_through_door' &&
        directApproveBody?.error?.message === USUAL_REFUSAL,
      `expected 403 not_through_door with usual sentence, got ${directApprove.status} ${JSON.stringify(directApproveBody)}`,
    );
    await page.goto(`${doorUrl}/ui/c/${tagByName.studio}/approvals`);
    await page.locator('#main h1').first().waitFor();
    await page.getByText(USUAL_REFUSAL).first().waitFor({ timeout: 10_000 });
    await shot(page, '05-desktop-refused-approval.png');
    log('waiting operator_address.set refused on page and API with usual sentence');

    // Large body (>1 MiB) through the real door: company refuses with 400 (or door returns 413 too_large if cut off).
    const hugeRes = await fetch(`${doorUrl}/ui/c/${tagByName.studio}/api/v1/operations/settings.read`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${desktopSession.token}`,
        origin: doorUrl,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ slug: SLUG, pad: 'x'.repeat(1_200_000) }),
    });
    const hugeBody = await hugeRes.json();
    check(
      (hugeRes.status === 400 || hugeRes.status === 413) && hugeBody?.error?.code,
      `expected 400 or 413 from door on >1 MiB body, got ${hugeRes.status} ${JSON.stringify(hugeBody)}`,
    );
    log(`door refused >1 MiB body cleanly (${hugeRes.status} ${hugeBody.error.code})`);

    // Half-written swap warning
    await page.goto(`${doorUrl}/ui/c/${tagByName.studio}/devices`);
    await page.getByRole('button', { name: 'Rename Desktop walk' }).click();
    const renameInput = page.getByLabel('New name for Desktop walk');
    await renameInput.fill('Half a na');
    await page.locator('.who-open').click();
    await page.locator(`dialog [data-company="${tagByName.garden}"]`).click();
    await page.getByRole('group', { name: 'Change to Example Garden?' }).waitFor();
    await shot(page, '06-desktop-half-written.png');
    await page.getByRole('button', { name: 'Stay here' }).click();
    await page.keyboard.press('Escape');
    check(new URL(page.url()).pathname.includes(tagByName.studio), 'half-written Stay left Studio');
    check((await renameInput.inputValue()) === 'Half a na', 'half-written input was not preserved');
    log('half-written swap prompted and Stay kept typed text');

    // Stop one company (Garden) while Bakery tab stays open, then start Garden again on a NEW port
    const bakeryTab = await desktopContext.newPage();
    await bakeryTab.goto(`${doorUrl}/ui/c/${tagByName.bakery}/home`);
    await bakeryTab.getByText('Example Bakery').first().waitFor();

    const garden = companies[1];
    await page.goto(`${doorUrl}/ui/c/${tagByName.garden}/home`);
    await page.getByText('Example Garden').first().waitFor();

    const gardenStop = await garden.proc.stop(80_000);
    log(`stopped Example Garden in ${gardenStop.durationMs} ms (code=${gardenStop.code} signal=${gardenStop.signal})`);

    // Reload Garden tab while down: page should say it does not answer / is not running; Bakery stays fine.
    await page.reload();
    await page
      .getByText(/not running|does not answer|starting again/i)
      .first()
      .waitFor({ timeout: 10_000 });
    await shot(page, '07-desktop-company-down.png');
    await bakeryTab.reload();
    await bakeryTab.getByText('Example Bakery').first().waitFor();

    // Restart Garden on a new free port and verify Garden tab recovers by itself
    const newGardenPort = await freePort();
    garden.port = newGardenPort;
    garden.env = { ...garden.env, CARDEA_PORT: String(newGardenPort) };
    garden.proc = await spawnService(garden.env, ['start'], newGardenPort, 'Example Garden (restarted)');
    services.push(garden.proc);
    log(`restarted Example Garden on new port ${newGardenPort}`);
    await page.getByText('Example Garden').first().waitFor({ timeout: 15_000 });
    await shot(page, '08-desktop-company-back.png');
    await bakeryTab.close();
    log('Example Garden recovered automatically after restart on new port');

    // Restart the door on the same port and verify browser stays signed in
    const doorStop = await doorProc.stop(15_000);
    log(`stopped cardea door serve in ${doorStop.durationMs} ms (code=${doorStop.code})`);
    doorProc = await spawnService(doorEnv, ['door', 'serve'], doorPort, 'cardea door serve (restarted)');
    await page.goto(`${doorUrl}/ui/c/${tagByName.studio}/home`);
    await page.getByText('Example Studio').first().waitFor();
    await page.locator('.who-open').waitFor();
    await waitFor(
      () => page.evaluate((tag) => localStorage.getItem('cardea.door.last') === tag, tagByName.studio),
      'cardea.door.last saved for Studio',
    );
    log('restarted door; browser stayed signed in without a code');

    // Restart the browser (close persistent context, reopen same userDataDir)
    await desktopContext.close();
    desktopContext = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
      args: launchArgs,
      executablePath,
    });
    const page2 = desktopContext.pages()[0] ?? (await desktopContext.newPage());
    page2.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
    await page2.goto(`${doorUrl}/ui/`);
    await page2.waitForURL(new RegExp(`/ui/c/${tagByName.studio}/home`));
    await page2.getByText('Example Studio').first().waitFor();
    log('restarted browser; still signed in and returned to last company');

    // Talk WebSocket through the real door to Example Studio
    await new Promise((resolveWs, rejectWs) => {
      const ws = new WebSocket(`ws://${HOST}:${doorPort}/ui/c/${tagByName.studio}/api/v1/ui/voice`, {
        headers: { origin: doorUrl },
      });
      const timer = setTimeout(() => {
        ws.terminate();
        rejectWs(new Error('talk socket timed out waiting for audio reply'));
      }, 15_000);
      let gotSession = false;
      let audioBytes = 0;
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'start', token: desktopSession.token, receptionist: SLUG }));
      });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(data.toString());
          if (msg.t === 'session' && msg.id) {
            gotSession = true;
            // Send 300 ms of loud 16 kHz PCM so fakeGoogleServer emits a transcription turn.
            const frame = Buffer.alloc(3200); // 100 ms of 16 kHz PCM16
            for (let i = 0; i < frame.length / 2; i++) {
              frame.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / 16_000) * 6000), i * 2);
            }
            ws.send(frame, { binary: true });
            ws.send(frame, { binary: true });
            ws.send(Buffer.alloc(3200), { binary: true }); // trailing silence
          } else if (msg.t === 'refused' || msg.t === 'unavailable' || msg.t === 'busy') {
            clearTimeout(timer);
            ws.close();
            rejectWs(new Error(`talk socket returned ${JSON.stringify(msg)}`));
          }
          return;
        }
        audioBytes += Buffer.from(data).length;
        if (gotSession && audioBytes >= 1000) {
          clearTimeout(timer);
          ws.close();
          resolveWs(audioBytes);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        rejectWs(err);
      });
    });
    log('talk WebSocket through real door opened session and streamed assistant PCM audio back');

    // Phone width (390x844) sign-in + open SSE stream + live device removal measured under 1 second
    const doorCodePhone = formatCode(createPairing(doorDir, { receptionists: [], name: 'Phone walk' }));
    phoneBrowser = await chromium.launch({ headless: true, args: launchArgs, executablePath });
    const phoneContext = await phoneBrowser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const phonePage = await phoneContext.newPage();
    phonePage.on('pageerror', (err) => pageErrors.push(`phone pageerror: ${err.message}`));
    await phonePage.goto(`${doorUrl}/ui/`);
    await phonePage.getByLabel('Pairing code').fill(doorCodePhone);
    await phonePage.getByRole('button', { name: 'Sign in' }).click();
    await phonePage.waitForURL(new RegExp(`/ui/c/${tagByName.studio}/home`));
    await phonePage.getByText('Example Studio').first().waitFor();
    await phonePage.locator('.who-open').getByText('Front desk').waitFor();
    const overflow = await phonePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(!overflow, 'phone width (390px) had horizontal overflow');
    await shot(phonePage, '09-phone-home.png');

    await phonePage.locator('.who-open').click();
    await phonePage.locator('dialog [data-company]').first().waitFor();
    await shot(phonePage, '10-phone-menu.png');
    await phonePage.keyboard.press('Escape');

    const phoneSession = await phonePage.evaluate(() =>
      JSON.parse(localStorage.getItem('cardea.door.session') ?? 'null'),
    );
    check(phoneSession?.token, 'phone missing cardea.door.session');

    // Open an explicit SSE stream with the phone's token so we can measure exact ms to stream close + refusal.
    const streamController = new AbortController();
    const streamRes = await fetch(`${doorUrl}/ui/c/${tagByName.studio}/api/v1/events/stream?slug=${SLUG}`, {
      headers: { authorization: `Bearer ${phoneSession.token}` },
      signal: streamController.signal,
    });
    check(streamRes.status === 200 && streamRes.body, `phone stream failed: ${streamRes.status}`);
    const reader = streamRes.body.getReader();
    const firstChunk = await reader.read();
    check(!firstChunk.done, 'phone stream closed before removal');

    // Prepare desktop /devices page to remove Phone walk
    await page2.goto(`${doorUrl}/ui/c/${tagByName.studio}/devices`);
    const phoneCard = page2.locator('li.card[aria-label="Phone walk"]');
    await phoneCard.waitFor();
    await phoneCard.getByRole('button', { name: 'Remove' }).click();
    const confirmBtn = phoneCard.getByRole('button', { name: 'Confirm' });
    await confirmBtn.waitFor();

    const streamEnded = (async () => {
      try {
        for (;;) {
          const { done } = await reader.read();
          if (done) return performance.now();
        }
      } catch {
        return performance.now();
      }
    })();

    const removeStart = performance.now();
    await confirmBtn.click();
    const streamClosedAt = await streamEnded;
    const streamClosedMs = Math.round(streamClosedAt - removeStart);

    // Verify next request with phone's token is immediately refused
    const refusedAt = await waitFor(async () => {
      const r = await fetch(`${doorUrl}/door/v1/companies`, {
        headers: { authorization: `Bearer ${phoneSession.token}` },
      });
      if (r.status === 401) return performance.now();
      return null;
    }, 'phone token refusal');
    const refusedMs = Math.round(refusedAt - removeStart);

    check(streamClosedMs < 1000, `phone stream took ${streamClosedMs} ms to close (must be < 1000 ms)`);
    check(refusedMs < 1000, `phone token took ${refusedMs} ms to be refused (must be < 1000 ms)`);
    log(`removed Phone walk: open stream ended in ${streamClosedMs} ms, token refused in ${refusedMs} ms`);

    // Phone browser should land on Sign in
    await phonePage.getByRole('heading', { name: 'Sign in', level: 1 }).waitFor({ timeout: 5_000 });
    await shot(phonePage, '11-phone-signed-out.png');
    await phoneContext.close();

    check(pageErrors.length === 0, `browser page errors:\n${pageErrors.join('\n')}`);

    // Stop door cleanly
    const finalDoorStop = await doorProc.stop(15_000);
    doorProc = undefined;
    check(finalDoorStop.code === 0, `door final stop exited ${finalDoorStop.code}`);

    const totalSec = ((performance.now() - startedAll) / 1000).toFixed(1);
    console.log(
      `walk-one-page: ok (${totalSec}s, streamClosedMs=${streamClosedMs}, refusedMs=${refusedMs}, gardenStopMs=${gardenStop.durationMs})`,
    );
  } finally {
    await desktopContext?.close().catch(() => {});
    await phoneBrowser?.close().catch(() => {});
    if (doorProc) await doorProc.stop(5_000).catch(() => {});
    await Promise.all(services.map((s) => s.stop(5_000).catch(() => {})));
    await Promise.all(closers.map((fn) => fn().catch(() => {})));
    if (ownedRoot && process.env.CARDEA_WALK_KEEP !== '1') {
      rmSync(runRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(`walk-one-page: FAILED — ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exit(1);
});
