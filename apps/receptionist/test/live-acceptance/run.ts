// `scripts/live-acceptance` (PANT-2788): the acceptance run of docs/first-receptionist.md as a script.
//
// The phone, through the built `cardea` binary on a scratch install with a phone number:
//   fit caller    says the fit fixture's lines; the install forwards it. The operator's phone checks the
//                 caller ID it was rung with and the whisper, presses 1, and speaks; the caller hears it.
//   non-fit       says the no-fit fixture's lines; a message is taken and the operator is never rung.
//   unanswered    a fit caller whose forward the operator's phone lets ring out.
// The own server (S11.09): the receptionist moved over SSH, installed and started there, its settings
// arrived without a secret, and the operator listener answering.
//
// Two modes, one script:
//   fake (default, in scripts/verify)  a fake Plivo network and a fake Deepgram on loopback, reached through
//       the test provider pack, with the stub model answering the fixtures' decisions; the move goes to the
//       fake SSH host of the S11.09 tests. Spends nothing and moves no check in the ledger.
//   live (`scripts/live-acceptance --spend`)  the real Plivo and Deepgram and the operator's own model, with
//       only what the setup wizard holds (source.ts); it refuses, naming what is missing, before anything is
//       spent. The install's number is bought for the run, the caller and the operator's phone are two more
//       numbers of the same account, and a quick tunnel is the public address. The move goes to a local
//       container over SSH, once a person approves it at a terminal (D41). The carrier's callbacks are
//       written as fixtures and the results go into docs/live-checks.yaml.
//
// Every carrier callback goes through the recording proxy on its way to the install or the phones.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { decodeSecretKey, Secret } from '@cardea/conversation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalSecretBackend, localSecretsPath } from '../../src/adapters/secrets-local.js';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { cleanups, runCli, SLUG, scratchDir, spawnStart, track } from '../e2e/binary-rig.js';
import { fakeServer, SERVER, whereHome } from '../settings/where-harness.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { freePort } from '../support/free-port.js';
import { conversationFixture } from '../support/scripted-conversation.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { type CheckResult, type LiveAcceptanceCheck, writeLedger } from './ledger.js';
import {
  digits,
  FAKE,
  FAKE_AUTH_TOKEN,
  fakeNetwork,
  GREETING,
  liveNetwork,
  type Network,
  OPERATOR_APP,
  plivo,
  waitFor,
} from './network.js';
import { type CallRecord, GOODBYE_LINE, OPERATOR_LINE, phonesServer } from './phones.js';
import { recordingProxy } from './proxy.js';
import { sanitise } from './sanitise.js';
import { containerServer } from './server.js';
import { type LiveSource, liveSource, reportRefusal } from './source.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const cliEntry = join(repoRoot, 'apps/receptionist/dist/cli/main.js');
const LIVE = process.env.CARDEA_LIVE_SPEND === '1';
const MODE = LIVE ? 'live' : 'fake';
const date = new Date().toISOString().slice(0, 10);
const FIXTURES = 'apps/receptionist/test/fixtures/plivo-live';

/**
 * What each part of the run proved. Undefined: the part did not run. A part sets its entry false when it
 * starts and true only when every assertion of it held, so a run that stopped half-way records a failure.
 */
const proved: {
  fit?: boolean;
  noFit?: boolean;
  /** An unanswered forward took a message (PANT-3090: today it does not). */
  unansweredMessage?: boolean;
  server?: boolean;
} = {};

/** The fixture's decisions, forwarding to the one target the wizard creates. */
async function decisions(name: string): Promise<unknown[]> {
  return (await fixtureDecisions(name)).map((decision) =>
    decision.action?.type === 'forward'
      ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
      : decision,
  );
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
function cliEnv(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = LIVE ? { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } : {};
  return { ...base, ...extra };
}

/** Every secret value a home holds, read through its backend; for "no secret crossed" checks only. */
async function secretValues(home: string): Promise<string[]> {
  const text = readFileSync(localSecretsPath(home), 'utf8');
  const backend = createLocalSecretBackend({ home, env: {} });
  const values: string[] = [];
  for (const line of text.split('\n')) {
    const name = line.slice(0, Math.max(0, line.indexOf('=')));
    const key = decodeSecretKey(name);
    const value = key ? await backend.read(key) : name ? line.slice(name.length + 1) : '';
    if (value && value.length >= 8) values.push(value);
  }
  return values;
}

describe(`scripts/live-acceptance (${MODE})`, () => {
  let source: LiveSource | undefined;
  // The wizard's keys, as 0600 files both parts of the run read; removed when the run ends.
  const keyDir = LIVE ? mkdtempSync(join(tmpdir(), 'cardea-live-acceptance-keys-')) : '';

  beforeAll(async () => {
    if (!LIVE) return;
    try {
      source = await liveSource(keyDir);
    } catch (error) {
      reportRefusal(error);
      throw error;
    }
  });

  afterAll(() => {
    if (!LIVE) return;
    rmSync(keyDir, { recursive: true, force: true });
    const evidence = `scripts/live-acceptance --spend on ${date}; carrier fixtures in ${FIXTURES}/`;
    const results: Partial<Record<LiveAcceptanceCheck, CheckResult>> = {};
    const result = (passed: boolean): CheckResult => ({ status: passed ? 'passed' : 'failed', date, evidence });
    if (proved.fit !== undefined) {
      // The callback names, the caller ID on the connected leg and the A-leg lookup are what the fit call proves.
      results['plivo-callbacks'] = result(proved.fit);
      results['s11-16-one-phone'] = result(proved.fit && proved.unansweredMessage === true);
    }
    if (proved.server !== undefined) results['s11-09-own-server'] = result(proved.server);
    // The script covers the wizard, the bought number, put-through and message; stopping a recording and
    // following a restarted quick tunnel are still steps 7 and 8 of the hand-run list. So a failure here
    // fails the check, and a pass leaves it for those two steps.
    if ((proved.fit ?? true) === false || (proved.noFit ?? true) === false) {
      results['first-receptionist-acceptance'] = result(false);
    }
    writeLedger(join(repoRoot, 'docs/live-checks.yaml'), results);
    const moved = Object.entries(results).map(([id, r]) => `${id}=${r?.status}`);
    console.log(`live-acceptance: docs/live-checks.yaml: ${moved.join(', ') || 'nothing ran'}`);
    if (!results['first-receptionist-acceptance']) {
      console.log(
        'live-acceptance: first-receptionist-acceptance still needs steps 7 (stop recording) and 8 (restarted quick tunnel) of docs/first-receptionist.md',
      );
    }
  });

  it('the phone: a fit caller is whispered and put through, a non-fit caller leaves a message', async () => {
    proved.fit = false;
    proved.noFit = false;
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
    const net: Network =
      LIVE && source ? await liveNetwork(root, proxy.port, source) : await fakeNetwork(root, () => proxy.url);
    if (net.publicUrl !== publicUrl) {
      // The phones' webhooks are signed over the public address: serve them on it, on the same port.
      publicUrl = net.publicUrl;
      const port = phones.port;
      await phones.close();
      phones = await phonesServer(publicUrl, () => authToken, port);
    }
    track(phones);
    authToken = net.authToken;
    if (LIVE && process.env.CARDEA_LIVE_KEEP_NUMBER !== '1') {
      for (const number of net.bought)
        cleanups.push(async () => void (await plivo(net, 'DELETE', `Number/${number}/`)));
    }
    const env = cliEnv({ ...net.env, CARDEA_PORT: String(operatorPort), CARDEA_PUBLIC_PORT: String(publicPort) });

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

    // Step 1: setup through the binary, with the wizard's answers: a number is bought (or the given one used).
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

    // Step 2: the doctor finds no failure, and the settings show the model and the number, never a key.
    const doctor = await runCli(['doctor'], env, !LIVE);
    expect(doctor.code, `${doctor.out}\n${doctor.err}`).toBe(0);
    const shown = await runCli(['settings', 'show', SLUG, '--json'], env, !LIVE);
    expect(shown.code, shown.err).toBe(0);
    const adapters = JSON.parse(shown.out).adapters as {
      capability: string;
      adapter: string | null;
      settings: string;
    }[];
    expect(adapters.find((a) => a.capability === 'llm')?.adapter).toBeTruthy();
    expect(adapters.find((a) => a.capability === 'numbers')).toMatchObject({ adapter: 'numbers.plivo' });
    expect(shown.out).not.toContain(net.authToken);

    // Step 5: `cardea start` binds the number to the public address; the install's number is the one bound.
    const started = spawnStart(env, !LIVE);
    let installNumber = net.numbers.install ? digits(net.numbers.install) : undefined;
    await waitFor(async () => {
      if (started.child.exitCode !== null) return true;
      const list = await plivo<{ objects: { number: string; application?: string | null }[] }>(
        net,
        'GET',
        'Number/?limit=100',
      );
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
    expect(adapters.find((a) => a.capability === 'numbers')?.settings).toContain(`+${installNumber}`);
    if (LIVE && !net.numbers.install && process.env.CARDEA_LIVE_KEEP_NUMBER !== '1') {
      // A number bought for the run is given back at the end; CARDEA_LIVE_KEEP_NUMBER=1 keeps it.
      cleanups.push(async () => void (await plivo(net, 'DELETE', `Number/${installNumber}/`)));
    }

    /** One scripted call from the caller number to the install. Resolves when the call is recorded. */
    async function call(
      fixture: string,
      count: number,
      opts: { operatorAnswers?: boolean } = {},
    ): Promise<{ record: CallRecord; from: number }> {
      const script = await loadConvoScript(conversationFixture(fixture));
      net.script?.(await decisions(fixture));
      const from = proxy.recorded.length;
      const record = phones.next(script.caller, opts);
      await plivo(net, 'POST', 'Call/', {
        from: digits(net.numbers.caller),
        to: installNumber as string,
        answer_url: phones.callerAnswerUrl,
        answer_method: 'POST',
        hangup_url: phones.callerHangupUrl,
        hangup_method: 'POST',
      });
      await waitFor(async () => record.callerDone && (await outcomes(env)).length >= count, LIVE ? 300_000 : 90_000);
      return { record, from };
    }

    const fixtures: Record<string, ReturnType<typeof sanitise>> = {};
    const numbers = {
      [installNumber as string]: FAKE.install,
      [digits(net.numbers.caller)]: FAKE.caller,
      [operator]: FAKE.operator,
    };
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
      proved.fit = true;

      // The non-fit caller: a message is taken and the operator's phone never rings.
      const noFit = await call('no-fit-message.convo.yaml', 2);
      fixtures['no-fit-message'] = sanitise(proxy.recorded.slice(noFit.from), numbers, date);
      expect(noFit.record.operatorFrom, 'the operator was not rung').toBeUndefined();
      expect((await outcomes(env)).sort()).toEqual(['forwarded', 'message_taken']);
      // Step 6: the message is listed with what the caller said about themselves.
      const listed = await runCli(['messages', 'list', SLUG, '--json'], env, !LIVE);
      expect(listed.code, listed.err).toBe(0);
      const messages = JSON.parse(listed.out).messages as { caller_name: string | null; summary: string }[];
      expect(messages).toHaveLength(1);
      expect(messages[0]?.summary).toBeTruthy();
      if (!LIVE) expect(messages[0]?.caller_name).toBe('Jordan Example');
      proved.noFit = true;

      // A fit caller the operator does not take: the operator's phone rings with the whisper and is left.
      proved.unansweredMessage = false;
      const unanswered = await call('fit-forward.convo.yaml', 3, { operatorAnswers: false });
      fixtures['fit-unanswered'] = sanitise(proxy.recorded.slice(unanswered.from), numbers, date);
      expect(unanswered.record.operatorFrom, 'the operator was rung').toBe(digits(net.numbers.caller));
      expect(unanswered.record.pressed).toBe(false);
      expect(unanswered.record.connected).toBe(false);
      const kinds = (await outcomes(env)).sort();
      proved.unansweredMessage = kinds.filter((kind) => kind === 'message_taken').length === 2;
      // PANT-3090: on Plivo an unanswered forward hangs up in silence and takes no message. This pins
      // today's behaviour so the fix has to change it here: the outcome then becomes message_taken.
      if (!LIVE) expect(kinds).toEqual(['ended', 'forwarded', 'message_taken']);
      expect(phones.refused, 'every webhook the phones got was signed').toEqual([]);
    } catch (error) {
      console.error(net.report?.() ?? '');
      console.error(`cardea start output:\n${started.output()}`);
      throw error;
    } finally {
      if (process.env.CARDEA_LIVE_ACCEPTANCE_TRACE === '1') console.log(net.report?.() ?? '');
      const out = LIVE ? join(repoRoot, FIXTURES) : join(root, 'fixtures');
      mkdirSync(out, { recursive: true });
      for (const [name, fixture] of Object.entries(fixtures)) {
        writeFileSync(join(out, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
      }
      console.log(`live-acceptance: ${Object.keys(fixtures).length} carrier fixtures written to ${out}`);
    }
  });

  it('the own server (S11.09): moved over SSH once approved, started there, no secret crossed', async () => {
    proved.server = false;
    if (LIVE && source) await liveMove(source);
    else await fakeMove();
    proved.server = true;
  });
});

/** The move to the fake SSH host of the S11.09 tests, through the real `where move` operation. */
async function fakeMove(): Promise<void> {
  const saved = { home: process.env.CARDEA_HOME, test: process.env.CARDEA_TEST };
  process.env.CARDEA_HOME = scratchDir('cardea-live-acceptance-server-');
  process.env.CARDEA_TEST = '1';
  cleanups.push(() => {
    for (const [name, value] of [
      ['CARDEA_HOME', saved.home],
      ['CARDEA_TEST', saved.test],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const handed = 'test-account-key-0000-never-on-the-server';
  const remote = fakeServer();
  const h = whereHome({ remote: remote.host });
  const made = await h.services.initInstance(h.home, request(alphaAnswers(SLUG), { [ACCOUNT_KEY]: Secret.of(handed) }));
  expect(made).toMatchObject({ ok: true });
  // The harness's person at the terminal approves; nothing reaches the host before.
  expect(remote.host.calls).toEqual([]);
  const moved = await h.cli(['where', 'move', SLUG, '--host', SERVER, '--json']);
  expect(moved.err).toBe('');
  expect(moved.code).toBe(0);
  const output = JSON.parse(moved.out.slice(moved.out.indexOf('{')));
  expect(output).toMatchObject({
    receptionist: SLUG,
    answering: true,
    operator_address: `http://127.0.0.1:8752 on ${SERVER}`,
    service: { enabled: true, active: true },
  });
  expect(remote.host.everything()).not.toContain(handed);
  expect(readFileSync(join(remote.home, 'secrets.env'), 'utf8')).not.toContain(handed);
}

/**
 * The move to a local container over SSH. The run never approves it: it prints the one command a person
 * runs at a terminal (D41), then waits for the server to answer.
 */
async function liveMove(source: LiveSource): Promise<void> {
  const root = scratchDir('cardea-live-acceptance-server-');
  const server = await containerServer(root, repoRoot);
  cleanups.push(() => server.close());
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  const env = cliEnv({ CARDEA_HOME: home });
  env.PATH = `${server.pathDir}:${env.PATH ?? ''}`;
  const keyFiles = Object.fromEntries(
    Object.entries(source.keys.answers).filter(([key]) => key.startsWith(source.model['adapters.llm'] ?? '-')),
  );
  const answers = answersYaml(root, {
    slug: SLUG,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'recording.audio_default': false,
    'phone.skip': true,
    ...source.model,
    ...keyFiles,
  });
  const init = await runCli(['init', '--answers', answers], env, false);
  expect(init.code, init.err).toBe(0);

  const script = join(root, 'approve-move.sh');
  writeFileSync(
    script,
    `#!/bin/sh\nPATH='${server.pathDir}':"$PATH" CARDEA_HOME='${home}' exec '${process.execPath}' '${cliEntry}' where move ${SLUG} --host ${server.alias}\n`,
    { mode: 0o700 },
  );
  console.log(
    `\nlive-acceptance: the move to the local server waits for your approval (D41). In another terminal run:\n\n  sh ${script}\n\nand approve it there. Waiting up to ${Math.round(approvalWaitMs() / 60_000)} minutes.\n`,
  );
  const cli = '.local/share/cardea/bin/cardea';
  await waitFor(async () => {
    const up = await server.ssh(`systemctl --user is-active cardea.service && ${cli} receptionist list --json`);
    return up.code === 0 && up.stdout.toString('utf8').includes(`"${SLUG}"`);
  }, approvalWaitMs());

  // Started there: the user service is active and the operator listener answers on the server's loopback.
  const health = await server.ssh(
    `node -e 'fetch("http://127.0.0.1:8752/health").then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))'`,
  );
  expect(health.code, health.stderr).toBe(0);
  // The settings arrived, blocked until the secrets are typed in there.
  const rows = await server.ssh(`${cli} receptionist list --json`);
  expect(JSON.parse(rows.stdout.toString('utf8')).receptionists).toMatchObject([{ slug: SLUG, state: 'blocked' }]);
  // No secret of this install is anywhere in the server's Cardea home, its incoming copy or its units.
  const packed = await server.ssh(
    'tar -czf - --ignore-failed-read .local/share/cardea/home .local/share/cardea/incoming .config/systemd 2>/dev/null',
    300_000,
  );
  const there = gunzipSync(packed.stdout).toString('latin1');
  expect(there.length).toBeGreaterThan(0);
  for (const value of await secretValues(home)) {
    expect(there.includes(value), 'a secret of this install is on the server').toBe(false);
  }
}

function approvalWaitMs(): number {
  return Number(process.env.CARDEA_LIVE_APPROVAL_WAIT_MS) || 30 * 60_000;
}
