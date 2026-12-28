#!/usr/bin/env node
// smoke: runs the built `cardea` binary the way an operator would, on a fresh
// instance home below TMPDIR and a free loopback port, with no network:
//
//   version, init, receptionist add, start (the URL, one line per receptionist
//   and the "no receptionist answers a phone number" line), GET /health -> 200, GET /api/v1/status
//   -> 401 without the token and 200 with it, a second start on the same port
//   refuses, then SIGTERM stops the service.
//
// It needs `npm run build` first. Exit 0 and a last line "smoke: ok" when every
// check passes; otherwise "smoke: <what failed>" and exit 1. The service is
// always stopped and the home always removed. The operator token is read from
// the home to send it and is never printed.
//
//   node scripts/smoke.mjs

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = join(root, 'apps/receptionist/dist/cli/main.js');
const HOST = '127.0.0.1';
const NO_CHANNEL = 'Not connected to any channel yet: no receptionist answers a phone number';
const START_TIMEOUT_MS = 30_000;

class SmokeError extends Error {}

function check(condition, message) {
  if (!condition) throw new SmokeError(message);
}

/** A loopback port that was free a moment ago. */
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, HOST, () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

/** The account's config folder of this run, beside its home: never the person's own (PANT-3701). */
const configOf = (home) => join(resolve(home, '..'), 'config');

/** The environment of every command: this home, this port, no public listener. */
function environment(home, port) {
  const env = { ...process.env, CARDEA_HOME: home, CARDEA_HOST: HOST, CARDEA_PORT: String(port) };
  // A Cardea that starts adds itself to the account's list of Cardeas, which the company menu shows.
  env.XDG_CONFIG_HOME = configOf(home);
  for (const name of ['CARDEA_PUBLIC_PORT', 'CARDEA_PUBLIC_HOST', 'CARDEA_PUBLIC_BASE_URL', 'CARDEA_TEST']) {
    delete env[name];
  }
  return env;
}

function run(env, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  return { status: result.status, out: result.stdout ?? '', err: result.stderr ?? '' };
}

function mustRun(env, ...args) {
  const result = run(env, ...args);
  check(result.status === 0, `cardea ${args[0]} exited ${result.status}: ${result.err.trim()}`);
  return result;
}

async function get(url, headers = {}) {
  const response = await fetch(url, { headers });
  return { status: response.status, body: await response.text() };
}

async function main() {
  check(existsSync(cli), `${cli} is missing; run npm run build first`);
  const home = join(mkdtempSync(join(tmpdir(), 'cardea-smoke-')), 'home');
  const port = await freePort();
  const env = environment(home, port);
  const base = `http://${HOST}:${port}`;
  let service;

  try {
    check(/^\d+\.\d+\.\d+/.test(mustRun(env, 'version').out), 'cardea version printed no version');
    mustRun(
      env,
      'init',
      '--yes',
      '--receptionist',
      'studio',
      '--brand',
      'Example Studio',
      '--blurb',
      'Design consulting.',
      '--record-audio',
    );
    mustRun(
      env,
      'receptionist',
      'add',
      'personal',
      '--yes',
      '--brand',
      'Example Studio',
      '--blurb',
      'Personal calendar.',
      '--no-record-audio',
    );

    let out = '';
    let err = '';
    service = spawn(process.execPath, [cli, 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    service.stdout.on('data', (chunk) => {
      out += chunk;
    });
    service.stderr.on('data', (chunk) => {
      err += chunk;
    });
    const exited = new Promise((done) => service.once('exit', (code, signal) => done({ code, signal })));

    // Wait for the listener: /health needs no token.
    const deadline = Date.now() + START_TIMEOUT_MS;
    let healthy = false;
    while (!healthy && Date.now() < deadline) {
      check(service.exitCode === null, `cardea start exited ${service.exitCode}: ${err.trim()}`);
      try {
        healthy = (await get(`${base}/health`)).status === 200;
      } catch {
        // Not listening yet.
      }
      if (!healthy) await new Promise((wake) => setTimeout(wake, 100));
    }
    check(healthy, `no 200 from ${base}/health within ${START_TIMEOUT_MS} ms`);

    check(out.includes(`Cardea is running at ${base}`), 'start did not print the operator URL');
    check(/^studio\s+Example Studio\s+ready$/m.test(out), 'start did not print the line for studio');
    check(/^personal\s+Example Studio\s+ready$/m.test(out), 'start did not print the line for personal');
    check(out.includes(NO_CHANNEL), 'start did not say that no receptionist answers a phone number');

    const closed = await get(`${base}/api/v1/status`);
    check(closed.status === 401, `status without the token answered ${closed.status}, expected 401`);

    const token = readFileSync(join(home, 'secrets.env'), 'utf8').match(/^CARDEA_OPERATOR_TOKEN=(.+)$/m)?.[1];
    check(token !== undefined, 'the home holds no operator token');
    check(!out.includes(token) && !err.includes(token), 'start printed the operator token');
    const open = await get(`${base}/api/v1/status`, { authorization: `Bearer ${token}` });
    check(open.status === 200, `status with the token answered ${open.status}, expected 200`);
    const slugs = JSON.parse(open.body).receptionists.map((r) => `${r.slug}:${r.state}`);
    check(slugs.join(',') === 'studio:ready,personal:ready', `status listed ${slugs.join(',') || 'nothing'}`);

    const listed = readFileSync(join(configOf(home), 'cardea', 'installs.json'), 'utf8');
    check(listed.includes(`${base}/`), "the running Cardea is not in this run's own list of Cardeas");

    const second = run(env, 'start');
    check(second.status === 1, `a second start on port ${port} exited ${second.status}, expected 1`);
    check(/already in use/.test(second.err), 'a second start did not say the port is in use');

    service.kill('SIGTERM');
    const end = await exited;
    check(end.code === 0, `cardea start ended with code ${end.code} signal ${end.signal} after SIGTERM`);
    service = undefined;
    let stopped = false;
    try {
      await get(`${base}/health`);
    } catch {
      stopped = true;
    }
    check(stopped, 'the service still answers after SIGTERM');
  } finally {
    if (service !== undefined && service.exitCode === null) service.kill('SIGKILL');
    rmSync(resolve(home, '..'), { recursive: true, force: true });
  }
}

try {
  await main();
  console.log('smoke: ok');
} catch (error) {
  console.error(`smoke: ${error instanceof SmokeError ? error.message : (error?.stack ?? error)}`);
  process.exitCode = 1;
}
