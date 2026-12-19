// `scripts/live-acceptance` (PANT-2788): the built `cardea` binary set up as a scratch install with a phone
// number, then called twice by a scripted phone and forwarded to a scripted operator phone.
//
//   fit caller   says the fit fixture's lines; the install forwards it. The operator's phone checks the
//                caller ID it was rung with and the whisper, presses 1, and speaks; the caller hears it.
//                The call is recorded as forwarded.
//   non-fit      says the no-fit fixture's lines; the install takes a message and never rings the operator.
//
// Two modes, one script:
//   fake (default, in scripts/verify)  a fake Plivo network and a fake Deepgram on loopback, reached through
//       the test provider pack; the stub model answers with the fixtures' decisions.
//   live (`scripts/live-acceptance --spend`)  the real Plivo and Deepgram and the operator's own model, with
//       only the keys the setup wizard holds (CARDEA_LIVE_KEYS_FROM, a wizard home). The install's number is
//       bought (or CARDEA_LIVE_NUMBER is used), the caller and operator are two more numbers of the same
//       account, and a quick tunnel (or CARDEA_LIVE_PUBLIC_URL) is the public address. The carrier's
//       callbacks are recorded, sanitised and written as contract fixtures, and docs/live-checks.yaml is
//       updated. Nothing is spent without --spend.
//
// Every carrier callback goes through the recording proxy on its way to the install or the phones.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { TEST_HOME_MARKER, TEST_PACK_ENV } from '../../src/testing/pack.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { cleanups, runCli, SLUG, scratchDir, spawnStart, track } from '../e2e/binary-rig.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { freePort } from '../support/free-port.js';
import { stubModelServer } from '../support/pack-servers.js';
import { conversationFixture } from '../support/scripted-conversation.js';
import { fakeDeepgram } from './fake-deepgram.js';
import { fakePlivoNet } from './fake-plivo-net.js';
import { wizardKeys } from './keys.js';
import { writeLedger } from './ledger.js';
import { type CallRecord, GOODBYE_LINE, OPERATOR_LINE, phonesServer } from './phones.js';
import { recordingProxy } from './proxy.js';
import { sanitise } from './sanitise.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const LIVE = process.env.CARDEA_LIVE_SPEND === '1';
const GREETING = 'Welcome to our studio.';
/** The 555 numbers of a fake run, and the placeholders a live run's numbers become in its fixtures. */
const FAKE = { install: '14155550103', caller: '14155550104', operator: '14155550105' } as const;
const FAKE_AUTH_ID = 'MAFAKEAUTHID00000000';
const FAKE_AUTH_TOKEN = 'fake-plivo-auth-token';
const FAKE_DEEPGRAM_KEY = 'fake-deepgram-key';
/** The name of the application the operator number runs during a run. */
const OPERATOR_APP = 'cardea-live-acceptance-operator';

interface Network {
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
  /** The model's scripted decisions for a call (fake run only). */
  script?: (decisions: unknown[]) => void;
  /** What the fake network saw, for a failing run's report. */
  report?: () => string;
}

const digits = (e164: string) => e164.replace(/^\+/, '');

/** Polls `check` (which may ask the network) every 250 ms until it holds; throws after `timeoutMs`. */
async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`the condition did not become true within ${timeoutMs / 1000} s`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

/** The Plivo REST API on `net`, as the account. */
async function plivo<T = Record<string, unknown>>(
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

/** The fixture's decisions, forwarding to the one target the wizard creates. */
async function decisions(name: string): Promise<unknown[]> {
  return (await fixtureDecisions(name)).map((decision) =>
    decision.action?.type === 'forward'
      ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
      : decision,
  );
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
async function fakeNetwork(root: string, proxyUrl: () => string): Promise<Network> {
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
    script: (answers) => model.script(answers),
    report: () =>
      [
        ...plivoNet.transcript.map((t) => `  ${t.leg} ${t.event} ${t.text}`),
        ...plivoNet.errors.map((e) => `  error: ${e}`),
        `  model asked ${model.asked.length} turn(s)`,
      ].join('\n'),
  };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; scripts/live-acceptance --help lists what a live run needs`);
  return value;
}

/** The real network, with only the keys the wizard home holds and the settings of CARDEA_LIVE_ANSWERS. */
async function liveNetwork(root: string, proxyPort: number): Promise<Network> {
  const keys = await wizardKeys(required('CARDEA_LIVE_KEYS_FROM'), root);
  const publicUrl = process.env.CARDEA_LIVE_PUBLIC_URL || (await quickTunnel(proxyPort));
  // Non-secret settings of the operator's model (adapter, base address, model name), as wizard answers.
  const settings = readFileSync(required('CARDEA_LIVE_ANSWERS'), 'utf8')
    .split('\n')
    .map((line) => /^([\w.-]+):\s*(.+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null && !m[1]?.endsWith('_FILE'))
    .map(([, key, value]) => [key as string, JSON.parse(value as string) as string | boolean]);
  const number = process.env.CARDEA_LIVE_NUMBER;
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  return {
    rest: `https://api.plivo.com/v1/Account/${keys.authId}/`,
    authId: keys.authId,
    authToken: keys.authToken,
    publicUrl,
    answers: {
      ...Object.fromEntries(settings),
      ...keys.answers,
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
    numbers: {
      ...(number ? { install: number } : {}),
      caller: required('CARDEA_LIVE_CALLER'),
      operator: required('CARDEA_LIVE_OPERATOR'),
    },
  };
}

function answersYaml(dir: string, answers: Record<string, string | boolean>): string {
  const file = join(dir, 'answers.yaml');
  const text = Object.entries(answers)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`)
    .join('\n');
  writeFileSync(file, `${text}\n`, { mode: 0o600 });
  return file;
}

async function outcomes(env: Record<string, string>): Promise<string[]> {
  const listed = await runCli(['calls', 'list', SLUG, '--json'], env, !LIVE);
  expect(listed.code, listed.err).toBe(0);
  return (JSON.parse(listed.out).calls as { outcome: { kind: string } }[]).map((c) => c.outcome.kind);
}

/** The env a live run's `cardea` gets: no test switches, nothing of this process beyond PATH and HOME. */
function cliEnv(net: Network, ports: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = LIVE ? { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } : {};
  return { ...base, ...net.env, ...ports };
}

it(`scripts/live-acceptance: a fit caller is whispered and put through, a non-fit caller leaves a message (${LIVE ? 'live' : 'fake'})`, async () => {
  const root = scratchDir('cardea-live-acceptance-');
  const operatorPort = await freePort();
  let publicPort = await freePort();
  while (publicPort === operatorPort) publicPort = await freePort();
  // The proxy is the run's public entrance: it needs the install's and the phones' ports, and the phones
  // need the public address, which on a live run is the tunnel to the proxy. The phones read it late.
  let publicUrl = TEST_PUBLIC_URL;
  let authToken = FAKE_AUTH_TOKEN;
  const proxyPort = LIVE && process.env.CARDEA_LIVE_PROXY_PORT ? Number(process.env.CARDEA_LIVE_PROXY_PORT) : 0;
  let phones = await phonesServer(TEST_PUBLIC_URL, () => authToken);
  const proxy = track(await recordingProxy(publicPort, phones.port, proxyPort));
  const net = LIVE ? await liveNetwork(root, proxy.port) : await fakeNetwork(root, () => proxy.url);
  if (net.publicUrl !== publicUrl) {
    // The phones' webhooks are signed over the public address: serve them on it, on the same port.
    publicUrl = net.publicUrl;
    const port = phones.port;
    await phones.close();
    phones = await phonesServer(publicUrl, () => authToken, port);
  }
  track(phones);
  authToken = net.authToken;
  const env = cliEnv(net, { CARDEA_PORT: String(operatorPort), CARDEA_PUBLIC_PORT: String(publicPort) });

  // The operator number answers with the scripted operator phone for the run, then gets its own back.
  const operator = digits(net.numbers.operator);
  const before = await plivo<{ application?: string | null }>(net, 'GET', `Number/${operator}/`);
  const app = await plivo<{ app_id: string }>(net, 'POST', 'Application/', {
    app_name: OPERATOR_APP,
    answer_url: phones.operatorAnswerUrl,
    answer_method: 'POST',
  });
  await plivo(net, 'POST', `Number/${operator}/`, { app_id: app.app_id });
  cleanups.push(async () => {
    const previous = before.application?.match(/Application\/(\d+)\/?$/)?.[1];
    if (previous) await plivo(net, 'POST', `Number/${operator}/`, { app_id: previous });
    await plivo(net, 'DELETE', `Application/${app.app_id}/`);
  });

  // Setup through the binary, with the wizard's answers: a number is bought (or the given one is used).
  const files = join(root, 'operator-files');
  mkdirSync(files, { mode: 0o700 });
  const answers = answersYaml(files, {
    slug: SLUG,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'screening.fit_criteria': 'Has a project starting within three months',
    'screening.greeting': GREETING,
    'forward.number': net.numbers.operator,
    'forward.label': 'Studio desk',
    'recording.audio_default': false,
    'reach.browser_voice': false,
    'reach.phone': true,
    'reach.carrier': 'plivo',
    'channel.phone-plivo.same_account_as_number': true,
    'phone.buy': 'first_match',
    ...net.answers,
  });
  const init = await runCli(['init', '--answers', answers], env, !LIVE);
  expect(init.code, init.err).toBe(0);

  // `cardea start` binds the number to the public address; the install's number is the one bound to it.
  const started = spawnStart(env, !LIVE);
  let installNumber = net.numbers.install ? digits(net.numbers.install) : undefined;
  await waitFor(async () => {
    if (started.child.exitCode !== null) return true;
    const list = await plivo<{ objects: { number: string; application?: string | null }[] }>(net, 'GET', 'Number/');
    for (const row of list.objects) {
      if (!row.application || row.number === operator || row.number === digits(net.numbers.caller)) continue;
      if (installNumber && row.number !== installNumber) continue;
      const id = row.application.match(/Application\/(\d+)\/?$/)?.[1];
      const bound = id ? await plivo<{ answer_url?: string }>(net, 'GET', `Application/${id}/`) : {};
      if (bound.answer_url?.startsWith(`${publicUrl}/hooks/`)) {
        installNumber = row.number;
        return true;
      }
    }
    return false;
  }, 120_000);
  expect(started.child.exitCode, started.output()).toBeNull();
  expect(installNumber).toBeDefined();
  if (LIVE && !net.numbers.install && process.env.CARDEA_LIVE_KEEP_NUMBER !== '1') {
    // A number bought for the run is given back at the end; CARDEA_LIVE_KEEP_NUMBER=1 keeps it.
    cleanups.push(async () => {
      await plivo(net, 'DELETE', `Number/${installNumber}/`);
    });
  }

  /** One scripted call from the caller number to the install. Resolves when the call is recorded. */
  async function call(fixture: string, count: number): Promise<{ record: CallRecord; from: number }> {
    const script = await loadConvoScript(conversationFixture(fixture));
    net.script?.(await decisions(fixture));
    const from = proxy.recorded.length;
    const record = phones.next(script.caller);
    await plivo(net, 'POST', 'Call/', {
      from: digits(net.numbers.caller),
      to: installNumber as string,
      answer_url: phones.callerAnswerUrl,
      answer_method: 'POST',
      hangup_url: phones.callerHangupUrl,
      hangup_method: 'POST',
    });
    let seen: string[] = [];
    await waitFor(
      async () => {
        if (!record.callerDone) return false;
        seen = await outcomes(env);
        return seen.length >= count;
      },
      LIVE ? 300_000 : 60_000,
    );
    return { record, from };
  }

  const results: Record<string, boolean> = {};
  const fixtures: Record<string, ReturnType<typeof sanitise>> = {};
  const numbers = {
    [installNumber as string]: FAKE.install,
    [digits(net.numbers.caller)]: FAKE.caller,
    [operator]: FAKE.operator,
  };
  const date = new Date().toISOString().slice(0, 10);
  try {
    // The fit caller: greeted, screened, whispered to the operator, who presses 1 and is put through.
    const fit = await call('fit-forward.convo.yaml', 1);
    fixtures['fit-forward'] = sanitise(proxy.recorded.slice(fit.from), numbers, date);
    expect(fit.record.callerHeard[0] ?? '').toMatch(/welcome to our studio/i);
    expect(fit.record.callerSaid.at(-1)).toBe(GOODBYE_LINE);
    expect(fit.record.operatorFrom, 'the operator sees the caller’s number').toBe(digits(net.numbers.caller));
    expect(fit.record.whisper.join(' ')).toMatch(/press\s*(1|one)\b/i);
    expect(fit.record.pressed).toBe(true);
    expect(fit.record.connected, `the caller heard: ${fit.record.callerHeard.join(' | ')}`).toBe(true);
    expect(fit.record.callerHeard.join(' ')).toMatch(new RegExp(OPERATOR_LINE.split(',')[0] as string, 'i'));
    expect(await outcomes(env)).toEqual(['forwarded']);
    results.fit = true;

    // The non-fit caller: a message is taken and the operator's phone never rings.
    const noFit = await call('no-fit-message.convo.yaml', 2);
    fixtures['no-fit-message'] = sanitise(proxy.recorded.slice(noFit.from), numbers, date);
    expect(noFit.record.operatorFrom, 'the operator was not rung').toBeUndefined();
    expect((await outcomes(env)).sort()).toEqual(['forwarded', 'message_taken']);
    results.noFit = true;
    expect(phones.refused, 'every webhook the phones got was signed').toEqual([]);
  } finally {
    const out = LIVE ? join(repoRoot, 'apps/receptionist/test/fixtures/plivo-live') : join(root, 'fixtures');
    mkdirSync(out, { recursive: true });
    for (const [name, fixture] of Object.entries(fixtures))
      writeFileSync(join(out, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
    if (results.noFit !== true) {
      console.error(
        [
          'live-acceptance: the run failed; what it saw:',
          `phones: ${JSON.stringify(phones.refused.length ? { refused: phones.refused } : {})}`,
          'callbacks:',
          ...proxy.recorded.map((r) => `  ${r.to} ${r.socket ? 'socket' : r.method} ${r.path}`),
          ...(net.report ? ['carrier:', net.report()] : []),
          'cardea start:',
          started.output().slice(-4000),
        ].join('\n'),
      );
    }
    if (LIVE) {
      const passed = results.fit === true && results.noFit === true;
      const evidence = `scripts/live-acceptance --spend; fixtures in apps/receptionist/test/fixtures/plivo-live/`;
      writeLedger(join(repoRoot, 'docs/live-checks.yaml'), {
        'live-acceptance': { status: passed ? 'passed' : 'failed', date, evidence },
        // The callback names, the caller ID on the connected leg and the A-leg lookup are what the fit call proves.
        'plivo-callbacks': { status: results.fit ? 'passed' : 'failed', date, evidence },
      });
    }
    console.log(`live-acceptance: fixtures written to ${out}; checks ${LIVE ? 'recorded' : 'not moved (fake run)'}`);
  }
});
