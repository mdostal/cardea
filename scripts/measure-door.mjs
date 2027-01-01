#!/usr/bin/env node
// Measures One Cardea (PANT-4911, s51-door-stays-up):
//   1. Talk sound delay directly to a company vs through `cardea door serve` (criterion: added delay <= 20 ms).
//   2. Door process memory (VmRSS) idle and with 3 open SSE streams + 1 active voice talk (target < 120 MB).
//   3. Company stop time while an SSE stream is held open (regression check for the 72 s stop fix).
//
// Run `npm run build` first, then:
//   node scripts/measure-door.mjs

import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { createPairing } from '../apps/receptionist/dist/control/ui/pairing.js';
import { createUiSession } from '../apps/receptionist/dist/home/token.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI = join(ROOT, 'apps/receptionist/dist/cli/main.js');
const HOST = '127.0.0.1';
const SLUG = 'desk';
const START_TIMEOUT_MS = 30_000;
const TURNS = 10;

const COMPANIES = [
  { key: 'studio', name: 'Example Studio', blurb: 'Brand identity and print design.', voice: true },
  { key: 'garden', name: 'Example Garden', blurb: 'Seasonal planting and stone paths.', voice: false },
  { key: 'bakery', name: 'Example Bakery', blurb: 'Sourdough loaves and morning buns.', voice: false },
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

function memoryMb(pid) {
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const kb = (field) => {
    const value = Number(new RegExp(`^${field}:\\s+(\\d+)\\s+kB$`, 'm').exec(status)?.[1]);
    check(Number.isFinite(value), `Could not read ${field} for pid ${pid}`);
    return Number((value / 1024).toFixed(1));
  };
  return { rssMb: kb('VmRSS'), privateMb: kb('RssAnon') };
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number(sorted[idx].toFixed(2));
}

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
      content = JSON.stringify({ summary: 'Short measured talk.' });
    } else if (fields?.changes !== undefined) {
      content = JSON.stringify({ changes: [] });
    } else {
      const reply = { say: 'Hello from Example Studio.', action: null, facts: {} };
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
        id: `chatcmpl-measure-${id}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? 'llama3.2',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
    );
  });
  await new Promise((r, j) => {
    server.once('error', j);
    server.listen({ host: HOST, port: 0 }, r);
  });
  return {
    url: `http://${HOST}:${server.address().port}`,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

async function startFakeGoogleServer() {
  const pcm24k = Buffer.alloc(24_000 * 2 * 0.2);
  for (let i = 0; i < pcm24k.length / 2; i++) {
    pcm24k.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 24_000) * 6000), i * 2);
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
          ws.send(JSON.stringify({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_START' } }));
          ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Hello' } } }));
          ws.send(JSON.stringify({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_END' } }));
        }
      });
    });
  });

  await new Promise((r, j) => {
    server.once('error', j);
    server.listen({ host: HOST, port: 0 }, r);
  });
  return {
    url: `http://${HOST}:${server.address().port}`,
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
  let err = '';
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (c) => {
    err += c;
  });
  const url = `http://${HOST}:${port}`;
  await waitHealthy(url, child, label, () => err);
  const stop = async () => {
    if (child.exitCode !== null) return 0;
    const t0 = performance.now();
    const exited = new Promise((r) => child.once('exit', () => r()));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    return Math.round(performance.now() - t0);
  };
  return { child, url, port, stop };
}

/** Measures one voice talk turn: connect, authenticate, send PCM, wait for first binary PCM audio reply. */
async function measureVoiceTurn(wsUrl, token, origin) {
  const frame = Buffer.alloc(3200); // 100 ms of 16 kHz PCM16
  for (let i = 0; i < frame.length / 2; i++) {
    frame.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / 16_000) * 6000), i * 2);
  }
  const silence = Buffer.alloc(3200);
  return new Promise((resolveMs, rejectMs) => {
    const ws = new WebSocket(wsUrl, { headers: { origin } });
    const timer = setTimeout(() => {
      ws.terminate();
      rejectMs(new Error(`voice turn timed out at ${wsUrl}`));
    }, 15_000);
    let sentAt = 0;
    ws.on('error', (err) => {
      clearTimeout(timer);
      rejectMs(err);
    });
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'start', token, receptionist: SLUG }));
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const ms = performance.now() - sentAt;
        clearTimeout(timer);
        ws.close();
        resolveMs(ms);
        return;
      }
      const msg = JSON.parse(data.toString());
      if (msg.t === 'session' && msg.id) {
        sentAt = performance.now();
        ws.send(frame, { binary: true });
        ws.send(frame, { binary: true });
        ws.send(silence, { binary: true });
      } else if (msg.t === 'refused' || msg.t === 'unavailable' || msg.t === 'busy') {
        clearTimeout(timer);
        ws.close();
        rejectMs(new Error(`voice error: ${JSON.stringify(msg)}`));
      }
    });
  });
}

/** Keeps an SSE stream open until AbortController aborts it; resolves once first chunk arrives. */
async function openSseStream(url, token) {
  const controller = new AbortController();
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    signal: controller.signal,
  });
  check(res.status === 200 && res.body !== null, `SSE stream at ${url} returned ${res.status}`);
  const reader = res.body.getReader();
  const first = await reader.read();
  check(!first.done, `SSE stream at ${url} ended immediately`);
  // Drain in background so buffers never back up.
  (async () => {
    try {
      while (!(await reader.read()).done) {
        // drain
      }
    } catch {
      // closed on abort
    }
  })();
  return () => controller.abort();
}

/** Opens an active voice talk WebSocket and keeps it open after receiving audio. */
function openActiveVoiceTalk(wsUrl, token, origin) {
  const frame = Buffer.alloc(3200);
  for (let i = 0; i < frame.length / 2; i++) {
    frame.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / 16_000) * 6000), i * 2);
  }
  const silence = Buffer.alloc(3200);
  return new Promise((resolveTalk, rejectTalk) => {
    const ws = new WebSocket(wsUrl, { headers: { origin } });
    const timer = setTimeout(() => {
      ws.terminate();
      rejectTalk(new Error('active voice talk timed out'));
    }, 15_000);
    ws.on('error', (err) => {
      clearTimeout(timer);
      rejectTalk(err);
    });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'start', token, receptionist: SLUG })));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        clearTimeout(timer);
        resolveTalk(() => ws.close());
        return;
      }
      const msg = JSON.parse(data.toString());
      if (msg.t === 'session' && msg.id) {
        ws.send(frame, { binary: true });
        ws.send(frame, { binary: true });
        ws.send(silence, { binary: true });
      }
    });
  });
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'cardea-measure-'));
  const configDir = join(root, 'config');
  const doorDir = join(configDir, 'cardea', 'door');
  mkdirSync(configDir, { recursive: true });

  const cleanups = [];
  const cleanup = async () => {
    for (const fn of cleanups.reverse()) await fn().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  };

  try {
    const model = await startModelServer();
    cleanups.push(() => model.close());
    const google = await startFakeGoogleServer();
    cleanups.push(() => google.close());

    const packPath = join(root, 'pack.json');
    writeFileSync(packPath, JSON.stringify({ v: 1, hosts: { 'generativelanguage.googleapis.com': google.url } }));

    const companies = [];
    for (const spec of COMPANIES) {
      const home = join(root, 'homes', spec.key);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'cardea-test-home'), 'measure\n');
      const port = await freePort();
      const answers = join(root, `answers-${spec.key}.yaml`);
      writeFileSync(
        answers,
        `${[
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
        ].join('\n')}\n`,
        { mode: 0o600 },
      );
      const env = cleanEnv({
        HOME: root,
        XDG_CONFIG_HOME: configDir,
        CARDEA_HOME: home,
        CARDEA_HOST: HOST,
        CARDEA_PORT: String(port),
        CARDEA_TEST_PACK: packPath,
      });
      await runCli(env, 'setup', '--answers', answers);
      if (spec.voice) {
        appendFileSync(join(home, 'secrets.env'), 'CARDEA_SECRET__DESK__STT_PGOOGLE__API_KEY=measure-google-key\n');
      }
      const svc = await spawnService(env, ['start'], port, spec.name);
      cleanups.push(() => svc.stop());
      companies.push({ spec, home, env, svc });
    }

    const doorPort = await freePort();
    const doorEnv = cleanEnv({
      HOME: root,
      XDG_CONFIG_HOME: configDir,
      CARDEA_DOOR_PORT: String(doorPort),
    });
    for (const c of companies) await runCli(doorEnv, 'door', 'add', c.home);
    const door = await spawnService(doorEnv, ['door', 'serve'], doorPort, 'door');
    cleanups.push(() => door.stop());

    // Measure idle memory of `cardea door serve` after brief settle.
    await new Promise((r) => setTimeout(r, 500));
    const idleMem = memoryMb(door.child.pid);

    // Sign in to the door and create a direct session on Example Studio.
    const code = createPairing(doorDir, { receptionists: [], name: 'Measure' });
    const pairRes = await fetch(`${door.url}/door/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: door.url },
      body: JSON.stringify({ code, device: 'Measure', remember: true }),
    });
    check(pairRes.status === 200, `door pair failed: ${pairRes.status}`);
    const { token: doorToken } = await pairRes.json();

    const listRes = await fetch(`${door.url}/door/v1/companies`, {
      headers: { authorization: `Bearer ${doorToken}` },
    });
    check(listRes.status === 200, `companies list failed: ${listRes.status}`);
    const { companies: listed } = await listRes.json();
    const studioTag = listed.find((c) => c.name === 'Example Studio')?.tag;
    check(studioTag, 'Example Studio tag missing');

    const studio = companies[0];
    const directSession = createUiSession(studio.home, {
      device: 'Direct measure',
      receptionists: [SLUG],
      remember: true,
    });

    const directWsUrl = `ws://${HOST}:${studio.svc.port}/api/v1/ui/voice`;
    const doorWsUrl = `ws://${HOST}:${doorPort}/ui/c/${studioTag}/api/v1/ui/voice`;

    // Warm up one turn on each path so JIT & company session opening are warmed.
    await measureVoiceTurn(directWsUrl, directSession.token, studio.svc.url);
    await measureVoiceTurn(doorWsUrl, doorToken, door.url);

    // Alternate direct/door order each pair to cancel host jitter and order bias.
    const directSamples = [];
    const doorSamples = [];
    for (let i = 0; i < TURNS; i++) {
      if (i % 2 === 0) {
        directSamples.push(await measureVoiceTurn(directWsUrl, directSession.token, studio.svc.url));
        doorSamples.push(await measureVoiceTurn(doorWsUrl, doorToken, door.url));
      } else {
        doorSamples.push(await measureVoiceTurn(doorWsUrl, doorToken, door.url));
        directSamples.push(await measureVoiceTurn(directWsUrl, directSession.token, studio.svc.url));
      }
    }
    const directMedianMs = percentile(directSamples, 0.5);
    const doorMedianMs = percentile(doorSamples, 0.5);
    const directP95Ms = percentile(directSamples, 0.95);
    const doorP95Ms = percentile(doorSamples, 0.95);
    const addedMedianMs = Number((doorMedianMs - directMedianMs).toFixed(2));

    // Measure RSS with 3 open SSE streams (one per company) + 1 active voice talk socket.
    const closeStreams = [];
    for (const c of listed) {
      closeStreams.push(await openSseStream(`${door.url}/ui/c/${c.tag}/api/v1/events/stream?slug=${SLUG}`, doorToken));
    }
    const closeTalk = await openActiveVoiceTalk(doorWsUrl, doorToken, door.url);
    await new Promise((r) => setTimeout(r, 500));
    const activeMem = memoryMb(door.child.pid);
    closeTalk();
    for (const close of closeStreams) close();

    // Measure real company stop time while a direct SSE stream is held open on it (72 s stop fix check).
    const garden = companies[1];
    const gardenDirect = createUiSession(garden.home, {
      device: 'Stop check',
      receptionists: [SLUG],
      remember: true,
    });
    const closeGardenStream = await openSseStream(
      `${garden.svc.url}/api/v1/events/stream?slug=${SLUG}`,
      gardenDirect.token,
    );
    const gardenStopWithStreamMs = await garden.svc.stop();
    closeGardenStream();

    const report = {
      turns: TURNS,
      directMedianMs,
      directP95Ms,
      doorMedianMs,
      doorP95Ms,
      addedMedianMs,
      idleRssMb: idleMem.rssMb,
      idlePrivateMb: idleMem.privateMb,
      activeRssMb: activeMem.rssMb,
      activePrivateMb: activeMem.privateMb,
      gardenStopWithStreamMs,
    };
    console.log(JSON.stringify(report, null, 2));

    check(addedMedianMs <= 20, `added talk delay ${addedMedianMs} ms exceeded 20 ms limit`);
    check(idleMem.privateMb < 120, `idle private memory ${idleMem.privateMb} MB exceeded 120 MB limit`);
    check(activeMem.privateMb < 120, `active private memory ${activeMem.privateMb} MB exceeded 120 MB limit`);
    check(
      gardenStopWithStreamMs < 2000,
      `company stop with open SSE stream took ${gardenStopWithStreamMs} ms (expected < 2000 ms)`,
    );
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
