// The phone network of a `scripts/live-acceptance` run (PANT-2788): the fake one on loopback that
// scripts/verify runs, or the real Plivo and Deepgram with only the keys the setup wizard holds.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_HOME_MARKER, TEST_PACK_ENV } from '../../src/testing/pack.js';
import { cleanups, track } from '../e2e/binary-rig.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { stubModelServer } from '../support/pack-servers.js';
import { fakeDeepgram } from './fake-deepgram.js';
import { fakePlivoNet } from './fake-plivo-net.js';
import type { LiveSource } from './source.js';

export const GREETING = 'Welcome to our studio.';
/** The 555 numbers of a fake run, and the placeholders a live run's numbers become in its fixtures. */
export const FAKE = { install: '14155550103', caller: '14155550104', operator: '14155550105' } as const;
const FAKE_AUTH_ID = 'MAFAKEAUTHID00000000';
export const FAKE_AUTH_TOKEN = 'fake-plivo-auth-token';
const FAKE_DEEPGRAM_KEY = 'fake-deepgram-key';
/** The name of the application the operator number runs during a run. */
export const OPERATOR_APP = 'cardea-live-acceptance-operator';

export interface Network {
  /** The Plivo REST base (`.../v1/Account/<id>/`). */
  rest: string;
  authId: string;
  authToken: string;
  publicUrl: string;
  /** Answers the install gets: carrier and speech keys, the model, the public address. */
  answers: Record<string, string | boolean>;
  /** Env for `cardea`: the test pack on a fake run, nothing on a live one. */
  env: Record<string, string>;
  numbers: { install?: string; caller: string; operator: string };
  /** Numbers bought for the run besides the install's, given back at the end unless kept. */
  bought: string[];
  /** The model's scripted decisions for a call (fake run only). */
  script?: (decisions: unknown[]) => void;
  /** What the fake network and speech saw, for a failing run's report. */
  report?: () => string;
}

export const digits = (e164: string) => e164.replace(/^\+/, '');

/** Polls `check` (which may ask the network) every 250 ms until it holds; throws after `timeoutMs`. */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`the condition did not become true within ${timeoutMs / 1000} s`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

/** The Plivo REST API on `net`, as the account. */
export async function plivo<T = Record<string, unknown>>(
  net: Pick<Network, 'rest' | 'authId' | 'authToken'>,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, string>,
): Promise<T> {
  const response = await fetch(`${net.rest}${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${net.authId}:${net.authToken}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Plivo ${method} ${path} answered HTTP ${response.status}`);
  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

function secretFile(dir: string, name: string, value: string): string {
  const file = join(dir, name);
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
  return file;
}

/** A quick tunnel to `port`; resolves with its https address. The cleanup stops exactly that process. */
async function quickTunnel(port: number): Promise<string> {
  const child: ChildProcess = spawn(
    process.env.CARDEA_LIVE_CLOUDFLARED ?? 'cloudflared',
    ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  cleanups.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  });
  return await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('the quick tunnel did not give an address within 60 s')), 60_000);
    const look = (chunk: Buffer) => {
      const found = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(chunk))?.[0];
      if (!found) return;
      clearTimeout(timer);
      done(found);
    };
    child.stdout?.on('data', look);
    child.stderr?.on('data', look);
    child.once('error', (error) => fail(new Error(`cloudflared could not start: ${error.message}`)));
  });
}

/** The fake network: Plivo, Deepgram and the model on loopback, reached through the test pack. */
export async function fakeNetwork(root: string, proxyUrl: () => string): Promise<Network> {
  const model = track(await stubModelServer());
  const deepgram = track(await fakeDeepgram(FAKE_DEEPGRAM_KEY));
  const plivoNet = track(
    await fakePlivoNet({
      authId: FAKE_AUTH_ID,
      authToken: FAKE_AUTH_TOKEN,
      owned: [FAKE.caller, FAKE.operator],
      forSale: [FAKE.install],
      // The public address is the proxy: https and wss on cardea.example.com become http and ws on loopback.
      deliver(url) {
        if (url.origin.replace(/^wss:/, 'https:') !== TEST_PUBLIC_URL) return url;
        const local = new URL(url.pathname + url.search, proxyUrl());
        if (url.protocol === 'wss:') local.protocol = 'ws:';
        return local;
      },
    }),
  );
  cleanups.push(() => {
    if (plivoNet.errors.length > 0) console.error(`fake Plivo errors:\n${plivoNet.errors.join('\n')}`);
  });
  const home = join(root, 'home');
  const pack = join(root, 'pack.json');
  writeFileSync(
    pack,
    JSON.stringify({
      v: 1,
      publicUrl: TEST_PUBLIC_URL,
      hosts: { 'api.plivo.com': plivoNet.url, 'api.deepgram.com': deepgram.url },
    }),
  );
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, TEST_HOME_MARKER), '');
  return {
    rest: `${plivoNet.url}/v1/Account/${FAKE_AUTH_ID}/`,
    authId: FAKE_AUTH_ID,
    authToken: FAKE_AUTH_TOKEN,
    publicUrl: TEST_PUBLIC_URL,
    answers: {
      'numbers.plivo.AUTH_ID_FILE': secretFile(root, 'plivo.id', FAKE_AUTH_ID),
      'numbers.plivo.AUTH_TOKEN_FILE': secretFile(root, 'plivo.token', FAKE_AUTH_TOKEN),
      'channel.phone-plivo.DEEPGRAM_API_KEY_FILE': secretFile(root, 'deepgram.key', FAKE_DEEPGRAM_KEY),
      'numbers.plivo.number_choice': 'search_and_buy',
      'numbers.plivo.area_code': '415',
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': `${model.url}/v1`,
      'llm.openai-compatible.model': 'llama3.2',
      'public_address.provider': 'cloudflared',
    },
    env: { CARDEA_HOME: home, [TEST_PACK_ENV]: pack },
    numbers: { caller: `+${FAKE.caller}`, operator: `+${FAKE.operator}` },
    bought: [],
    script: (answers) => model.script(answers),
    report: () =>
      [
        'fake Plivo transcript:',
        ...plivoNet.transcript.map((t) => `  ${t.leg} ${t.event} ${t.text}`),
        `fake Plivo errors: ${plivoNet.errors.join(' | ') || 'none'}`,
        `fake Deepgram spoke: ${deepgram.spoken.join(' | ')}`,
        `fake Deepgram heard: ${deepgram.heard.join(' | ')}`,
      ].join('\n'),
  };
}

/**
 * Two numbers of the account for the run's phones: the caller and the operator's phone. Numbers the
 * account holds with no application are used first (CARDEA_LIVE_CALLER and CARDEA_LIVE_OPERATOR name
 * them); any still missing are bought in CARDEA_LIVE_AREA_CODE (default 415) and given back after the run.
 */
async function runPhones(
  net: Pick<Network, 'rest' | 'authId' | 'authToken'>,
  exclude: string[],
): Promise<{ caller: string; operator: string; bought: string[] }> {
  const named = [process.env.CARDEA_LIVE_CALLER, process.env.CARDEA_LIVE_OPERATOR].map((n) => (n ? digits(n) : ''));
  const list = await plivo<{ objects: { number: string; application?: string | null }[] }>(
    net,
    'GET',
    'Number/?limit=100',
  );
  const spare = list.objects
    .filter((row) => !row.application && !exclude.includes(row.number) && !named.includes(row.number))
    .map((row) => row.number);
  const bought: string[] = [];
  const pick = async (given: string): Promise<string> => {
    if (given) return given;
    const free = spare.shift();
    if (free) return free;
    const area = process.env.CARDEA_LIVE_AREA_CODE ?? '415';
    const offer = await plivo<{ objects: { number: string }[] }>(
      net,
      'GET',
      `PhoneNumber/?country_iso=US&type=local&pattern=${encodeURIComponent(area)}&limit=1`,
    );
    const number = offer.objects[0]?.number;
    if (!number) throw new Error(`Plivo offers no local number in area code ${area} for the run's phones`);
    await plivo(net, 'POST', `PhoneNumber/${number}/`);
    bought.push(number);
    return number;
  };
  const caller = await pick(named[0] ?? '');
  const operator = await pick(named[1] ?? '');
  return { caller: `+${caller}`, operator: `+${operator}`, bought };
}

/**
 * The real network: the Plivo account, Deepgram key and model the wizard holds (`source`), a quick
 * tunnel (or CARDEA_LIVE_PUBLIC_URL) as the public address. The install's number is bought for the run
 * unless CARDEA_LIVE_NUMBER names one of the account's numbers.
 */
export async function liveNetwork(root: string, proxyPort: number, source: LiveSource): Promise<Network> {
  const { authId, authToken } = source.keys;
  if (!authId || !authToken) throw new Error('the wizard home holds no Plivo account key');
  const rest = `https://api.plivo.com/v1/Account/${authId}/`;
  const number = process.env.CARDEA_LIVE_NUMBER;
  const phones = await runPhones({ rest, authId, authToken }, number ? [digits(number)] : []);
  const publicUrl = process.env.CARDEA_LIVE_PUBLIC_URL || (await quickTunnel(proxyPort));
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  return {
    rest,
    authId,
    authToken,
    publicUrl,
    answers: {
      ...source.model,
      ...source.keys.answers,
      ...(number
        ? { 'numbers.plivo.number_choice': 'use_existing', 'phone.number': number }
        : {
            'numbers.plivo.number_choice': 'search_and_buy',
            'numbers.plivo.area_code': process.env.CARDEA_LIVE_AREA_CODE ?? '415',
          }),
      'public_address.provider': 'own_url',
      'public_address.url': publicUrl,
    },
    env: { CARDEA_HOME: home },
    numbers: { ...(number ? { install: number } : {}), caller: phones.caller, operator: phones.operator },
    bought: phones.bought,
  };
}
