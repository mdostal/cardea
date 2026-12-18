// PANT-2778: the built `cardea` binary, run as an operator runs it, against the test provider pack.
// A fresh test home is set up with `cardea init --answers` and served with `cardea start` in its own
// process; CARDEA_TEST_PACK points its carrier, tunnel and provider hosts at loopback fakes. A scripted
// fake-carrier call is answered by the stub model server, and the caller is forwarded. The same switch
// on a home without the test marker is refused before anything is written.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { INSTALL_MEMORY_APPLICATION_ID } from '../../src/store/install-memory-store.js';
import { RECEPTIONIST_APPLICATION_ID } from '../../src/store/receptionist-store.js';
import { openStoreForReading, type Store } from '../../src/store/sqlite.js';
import { packFetch, readTestPack, TEST_HOME_MARKER, TEST_PACK_ENV } from '../../src/testing/pack.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { calcomBooking, fakeCalcom } from '../support/fake-calcom-calendar.js';
import { fakeCalendly } from '../support/fake-calendly-calendar.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { CLIENT_ID, fakeGoogle } from '../support/fake-google-calendar.js';
import { AUDIO, fakeSpeech } from '../support/fake-speech.js';
import { fictionalNumbers, SENTINEL_SID } from '../support/fake-twilio-http.js';
import { freePort } from '../support/free-port.js';
import { fakeCarrierServer, fetchFakeServer, type LoopbackServer, stubModelServer } from '../support/pack-servers.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const cliEntry = join(repoRoot, 'apps/receptionist/dist/cli/main.js');
const SLUG = 'studio';
const FORWARD_NUMBER = '+442079460123';
const INVITE_ADDRESS = 'desk@example.com';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function track<T extends LoopbackServer>(server: T): T {
  cleanups.push(() => server.close());
  return server;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

/** Runs the built binary to completion; never blocks this process, which serves the fakes it calls. */
function runCli(args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [cliEntry, ...args],
      { cwd: repoRoot, env: { ...process.env, CARDEA_TEST: '1', ...env }, encoding: 'utf8', timeout: 60_000 },
      (error, out, err) => done({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
  });
}

/** Starts `cardea start` in its own process; the cleanup stops exactly that process and waits for it. */
function spawnStart(env: NodeJS.ProcessEnv): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, [cliEntry, 'start'], {
    cwd: repoRoot,
    env: { ...process.env, CARDEA_TEST: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks: string[] = [];
  child.stdout?.on('data', (c) => chunks.push(String(c)));
  child.stderr?.on('data', (c) => chunks.push(String(c)));
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await exited;
    clearTimeout(timer);
  });
  return { child, output: () => chunks.join('') };
}

function answersFile(dir: string, modelUrl: string, calcomKey: string, slug = SLUG): string {
  const secret = (name: string, value: string) => {
    const file = join(dir, name);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    return file;
  };
  const answers: Record<string, string | boolean> = {
    slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'adapters.llm': 'llm.openai-compatible',
    'llm.openai-compatible.baseUrl': `${modelUrl}/v1`,
    'llm.openai-compatible.model': 'llama3.2',
    'screening.fit_criteria': 'Has a project starting within three months',
    'forward.number': FORWARD_NUMBER,
    'forward.label': 'Studio desk',
    'recording.audio_default': true,
    'reach.browser_voice': false,
    'reach.phone': true,
    'numbers.twilio.ACCOUNT_SID_FILE': secret('carrier.sid', SENTINEL_SID),
    'numbers.twilio.AUTH_TOKEN_FILE': secret('carrier.token', TEST_AUTH_TOKEN),
    'numbers.twilio.number_choice': 'search_and_buy',
    'numbers.twilio.country': 'US',
    'numbers.twilio.area_code': '415',
    'channel.phone-twilio.same_account_as_number': true,
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
    'adapters.calendar': 'calendar.calcom',
    'calendar.calcom.API_KEY_FILE': secret('calcom.key', calcomKey),
    'meetings.invite_address': slug === SLUG ? INVITE_ADDRESS : `${slug}@example.com`,
    'meetings.record_audio': false,
  };
  const file = join(dir, 'answers.yaml');
  const text = Object.entries(answers)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`)
    .join('\n');
  writeFileSync(file, `${text}\n`, { mode: 0o600 });
  return file;
}

/** The fixture's decisions, forwarding to the one target the wizard creates. */
async function decisions(name: string) {
  return (await fixtureDecisions(name)).map((decision) =>
    decision.action?.type === 'forward'
      ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
      : decision,
  );
}

it('keeps late post-call requests out of the next caller’s script and turn count (PANT-2779)', async () => {
  const model = track(await stubModelServer());
  const ask = async (field: string) => {
    const response = await fetch(`${model.url}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'stub',
        messages: [],
        response_format: {
          type: 'json_schema',
          json_schema: { schema: { properties: { [field]: { type: field === 'changes' ? 'array' : 'string' } } } },
        },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { choices: [{ message: { content: string } }] };
    return JSON.parse(body.choices[0].message.content);
  };
  model.script([{ say: 'Hello' }, { say: 'Goodbye' }]);
  expect(await ask('say')).toEqual({ say: 'Hello' });
  expect(await ask('summary')).toEqual({ summary: expect.any(String) });
  expect(await ask('changes')).toEqual({ changes: [] });
  expect(await ask('say')).toEqual({ say: 'Goodbye' });
  expect(model.asked).toHaveLength(2);
});

describe('the built cardea start on the test provider pack (PANT-2778)', () => {
  it('answers a scripted fake-carrier call with the stub model and forwards the caller', async () => {
    const carrierApi = track(await fakeCarrierServer());
    const model = track(await stubModelServer());
    const speechApi = track(await fetchFakeServer(fakeSpeech().fetch, 'https://api.openai.com'));
    const calendly = fakeCalendly();
    const calendlyApi = track(await fetchFakeServer(calendly.fetchImpl, 'https://api.calendly.com'));
    const google = await fakeGoogle();
    cleanups.push(() => google.close());
    const googleApi = new URL(google.server.httpUrl).origin;
    // Cal.com: the in-process fake, served on loopback under api.cal.com, holding one booking that invites the desk.
    const calcom = await fakeCalcom([
      calcomBooking('pack-booking-1', new Date(Date.now() + 2 * 86_400_000).toISOString()),
    ]);
    cleanups.push(() => calcom.close());
    const calcomApi = track(await fetchFakeServer(calcom.fetchImpl, 'https://api.cal.com'));

    const root = scratchDir('cardea-test-pack-');
    const home = join(root, 'home');
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const files = join(root, 'operator-files');
    mkdirSync(files, { mode: 0o700 });
    const pack = join(root, 'pack.json');
    writeFileSync(
      pack,
      JSON.stringify({
        v: 1,
        carrier: carrierApi.url,
        publicUrl: TEST_PUBLIC_URL,
        hosts: {
          'api.openai.com': speechApi.url,
          'api.cal.com': calcomApi.url,
          'api.calendly.com': calendlyApi.url,
          'www.googleapis.com': googleApi,
          'oauth2.googleapis.com': googleApi,
        },
      }),
    );
    // Relay and Cal.com handle this call. Exercise the remaining routes over HTTP with the same pack.
    const request = packFetch(fetch, readTestPack(pack).hosts ?? {});
    const audio = await request('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      body: JSON.stringify({ input: 'Welcome', response_format: 'mp3' }),
    });
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(AUDIO.mp3);
    const me = await request('https://api.calendly.com/users/me', {
      headers: { authorization: `Bearer ${calendly.token}` },
    });
    expect(await me.json()).toEqual({ resource: { uri: calendly.userUri } });
    const token = await request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        client_secret: google.clientSecret,
        refresh_token: google.refreshToken,
      }),
    });
    const grant = (await token.json()) as { access_token: string };
    const events = await request('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      headers: { authorization: `Bearer ${grant.access_token}` },
    });
    expect(await events.json()).toMatchObject({ kind: 'calendar#events', items: [] });

    const operatorPort = await freePort();
    let publicPort = await freePort();
    while (publicPort === operatorPort) publicPort = await freePort();
    const env = {
      CARDEA_HOME: home,
      CARDEA_PORT: String(operatorPort),
      CARDEA_PUBLIC_PORT: String(publicPort),
      [TEST_PACK_ENV]: pack,
    };

    // Setup through the binary: the number is searched for and bought on the fake carrier.
    const init = await runCli(['init', '--answers', answersFile(files, model.url, calcom.apiKey)], env);
    expect(init.err).toBe('');
    expect(init.code).toBe(0);
    expect(carrierApi.twilio.calls('incoming.create')).toHaveLength(1);

    // `cardea start` in its own process: the fixed tunnel's address is bound to the bought number.
    const started = spawnStart(env);
    await waitFor(
      () => carrierApi.twilio.calls('incoming.update').length > 0 || started.child.exitCode !== null,
      90_000,
    );
    expect(started.child.exitCode, started.output()).toBeNull();
    const voiceUrl = String(carrierApi.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    expect(voiceUrl.startsWith(`${TEST_PUBLIC_URL}/hooks/`)).toBe(true);
    const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);

    // The fake carrier calls the public listener of the spawned process.
    const transport = loopbackTransport(`http://127.0.0.1:${publicPort}`);
    cleanups.push(() => transport.close());
    const carrier = new FakeCarrier({ transport, routeId });
    expect(carrier.hookUrl('voice')).toBe(voiceUrl);
    expect((await carrier.call({ send: { signature: null } })).answer.status).toBe(403);

    model.script(await decisions('fit-forward.convo.yaml'));
    const call = await carrier.call();
    expect(call.answer.status).toBe(200);
    const relay = await call.connect();
    for (const line of [
      'Hello, my name is Riley Sample.',
      'I am calling from Example Publishing.',
      'We have a book design project starting next month.',
    ]) {
      const before = relay.texts().length;
      relay.say(line);
      await waitFor(() => relay.texts().length > before, 20_000);
    }
    await waitFor(() => relay.handoff() !== undefined && !relay.isOpen(), 20_000);
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'operator' });
    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FORWARD_NUMBER);
    const operator = await call.operator({ kind: 'accept' });
    expect(operator.bridged).toBe(true);
    await call.bridgedCallEnds();

    // The answers came from the stub model server, asked over the wire with a JSON-schema response format,
    // and the caller's words reached it.
    expect(model.asked.length).toBeGreaterThan(0);
    expect(model.asked.every((req) => req.model === 'llama3.2' && req.response_format?.type === 'json_schema')).toBe(
      true,
    );
    expect(JSON.stringify(model.asked)).toContain('Example Publishing');

    // `cardea calls list` on the same home, while the service runs, shows the forwarded call.
    let outcomes: string[] = [];
    for (let attempt = 0; attempt < 50 && outcomes.length === 0; attempt++) {
      const listed = await runCli(['calls', 'list', SLUG, '--json'], env);
      expect(listed.code, listed.err).toBe(0);
      outcomes = (JSON.parse(listed.out).calls as { outcome: { kind: string } }[]).map((c) => c.outcome.kind);
      if (outcomes.length === 0) await new Promise((done) => setTimeout(done, 100));
    }
    expect(outcomes).toEqual(['forwarded']);

    // The calendar is read through the pack: `cardea meetings sync` on the running service reaches the fake
    // Cal.com with the operator's key, and the one booking that invites the desk is taken in.
    const synced = await runCli(['meetings', 'sync', SLUG, '--json'], env);
    expect(synced.code, synced.err).toBe(0);
    expect(calcomApi.seen.some((req) => req.method === 'GET' && req.path.startsWith('/v2/bookings'))).toBe(true);
    const answer = JSON.parse(synced.out) as { complete: boolean; meetings: Record<string, number> };
    expect(answer.complete).toBe(true);
    expect(
      Object.values(answer.meetings).reduce((sum, n) => sum + n, 0),
      synced.out,
    ).toBe(1);

    // Nothing printed holds the carrier's credentials.
    expect(started.output()).not.toContain(TEST_AUTH_TOKEN);
    expect(started.output()).not.toContain(SENTINEL_SID);
    expect(started.output() + synced.out + synced.err).not.toContain(calcom.apiKey);
  }, 240_000);

  it('refuses the switch on a home that is not a test home, and writes nothing', async () => {
    const root = scratchDir('cardea-test-pack-refused-');
    const pack = join(root, 'pack.json');
    writeFileSync(pack, JSON.stringify({ v: 1, publicUrl: TEST_PUBLIC_URL }));
    const home = join(root, 'home');
    mkdirSync(home, { mode: 0o700 });
    const env = { CARDEA_PORT: String(await freePort()), [TEST_PACK_ENV]: pack };

    // An ordinary home: no marker.
    for (const args of [['start'], ['init', '--slug', SLUG]]) {
      const run = await runCli(args, { ...env, CARDEA_HOME: home });
      expect(run.code).toBe(2);
      expect(run.err).toContain('is not a test home');
    }
    expect(readdirSync(home)).toEqual([]);

    // A marked home named with --home instead of CARDEA_HOME: the home must be unambiguous.
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const flagged = await runCli(['start', '--home', home], { ...env, CARDEA_HOME: '' });
    expect(flagged.code).toBe(2);
    expect(flagged.err).toContain('refused with --home');

    // No home at all.
    const none = await runCli(['start'], { ...env, CARDEA_HOME: '' });
    expect(none.code).toBe(2);
    expect(none.err).toContain('needs CARDEA_HOME');
    expect(readdirSync(home)).toEqual([TEST_HOME_MARKER]);
    expect(existsSync(join(home, 'cardea.sqlite'))).toBe(false);
  }, 240_000);
});

const fact = 'Cobalt Finch';
const poison = 'Scarlet Heron';
const question = 'What did we decide to call the new collection?';
const unknown = 'I have no name on file.';
const attested = 'TN-Validation-Passed-A';

async function serveDesks(slugs: string[]) {
  const home = scratchDir('cardea-callers-');
  writeFileSync(join(home, TEST_HOME_MARKER), '');
  const available = fictionalNumbers(slugs.length);
  const numbers = [...available];
  const api = track(await fakeCarrierServer({ available }));
  const calcom = await fakeCalcom();
  cleanups.push(() => calcom.close());
  const calendar = track(await fetchFakeServer(calcom.fetchImpl, 'https://api.cal.com'));
  const pack = join(home, 'pack.json');
  writeFileSync(
    pack,
    JSON.stringify({ v: 1, carrier: api.url, publicUrl: TEST_PUBLIC_URL, hosts: { 'api.cal.com': calendar.url } }),
  );
  const operator = await freePort();
  let port = await freePort();
  while (port === operator) port = await freePort();
  const env = {
    CARDEA_HOME: home,
    CARDEA_PORT: String(operator),
    CARDEA_PUBLIC_PORT: String(port),
    [TEST_PACK_ENV]: pack,
  };
  async function cli(...args: string[]) {
    const result = await runCli(args, env);
    expect(result.code, result.err + result.out).toBe(0);
  }
  const desks: Array<{ number: string; model: Awaited<ReturnType<typeof stubModelServer>>; db: Store }> = [];
  for (const [index, slug] of slugs.entries()) {
    const number = numbers[index];
    if (!number) throw new Error('missing fake phone number');
    // Separate endpoints prove which receptionist actually answered. No state carries between requests.
    const model = track(
      await stubModelServer((request) => {
        const prompt = JSON.stringify(request.messages);
        const name = [poison, fact].find((value) => prompt.includes(value));
        if (JSON.stringify(request.response_format).includes('"changes"')) {
          return {
            changes:
              name && prompt.includes('Please name')
                ? [{ op: 'add', kind: 'project', name: 'collection', value: name, by: 'the caller' }]
                : [],
          };
        }
        return {
          say: prompt.includes(question) ? (name ?? unknown) : 'Thank you for telling me.',
          action: null,
          facts: {},
        };
      }),
    );
    await cli(
      ...(index === 0 ? ['init'] : ['receptionist', 'add']),
      '--answers',
      answersFile(scratchDir('cardea-answers-'), model.url, calcom.apiKey, slug),
    );
    available.shift(); // Withdraw the purchased number before the next search.
    const db = await openStoreForReading(join(home, 'receptionists', slug, 'cardea.db'), {
      applicationId: RECEPTIONIST_APPLICATION_ID,
    });
    cleanups.push(() => db.close());
    desks.push({ number, model, db });
  }
  const started = spawnStart(env);
  await waitFor(() => numbers.every((n) => api.twilio.voiceUrl(n)) || started.child.exitCode !== null, 90000);
  expect(started.child.exitCode, started.output()).toBeNull();
  const transport = loopbackTransport(`http://127.0.0.1:${port}`);
  cleanups.push(() => transport.close());
  const memory = await openStoreForReading(join(home, 'install', 'memory.db'), {
    applicationId: INSTALL_MEMORY_APPLICATION_ID,
  });
  cleanups.push(() => memory.close());

  async function call(index: number, line: string, expected: string, stirVerstat: string | null = attested) {
    const desk = desks[index];
    if (!desk) throw new Error('missing desk');
    const { number, model, db } = desk;
    const url = new URL(api.twilio.voiceUrl(number) ?? '');
    const carrier = new FakeCarrier({ transport, routeId: url.pathname.split('/')[2] as string });
    const before = await db.all('select id from calls');
    const offset = model.asked.length;
    const session = await carrier.call({ to: number, ...(stirVerstat ? { stirVerstat } : {}) });
    expect(session.answer.status).toBe(200);
    const relay = await session.connect();
    relay.say(line);
    await waitFor(() => relay.spoken().length > 0, 20000);
    expect(relay.spoken()).toContain(expected);
    const prompt = JSON.stringify(model.asked.slice(offset));
    expect(prompt).toContain(line);
    if (stirVerstat !== attested) expect(prompt).not.toContain(fact);
    if (line === question) {
      expect(prompt).not.toContain(poison);
      expect(prompt.includes(fact)).toBe(expected === fact);
    }
    await session.hangUp();
    await expect
      .poll(async () => (await db.all('select id from calls')).length, { timeout: 20000 })
      .toBe(before.length + 1);
    if (stirVerstat === attested) {
      // Finish asynchronous card and transcript writes before the next call or snapshot.
      await expect
        .poll(
          async () =>
            (
              await db.all(
                "select call_id from card_updates join conversation_index using (call_id) where state = 'done'",
              )
            ).length,
          { timeout: 30000 },
        )
        .toBe((await db.all("select id from calls where caller_assurance = 'carrier_attested'")).length);
    }
  }
  return { call, cli, memory, desks };
}

it('acceptance:callers on built cardea start (PANT-2792)', async () => {
  const { call, cli, memory, desks } = await serveDesks([SLUG, 'gallery']);
  await call(0, 'Please name my collection Cobalt Finch.', 'Thank you for telling me.');
  await expect
    .poll(async () => JSON.stringify(await memory.all('select value from adapter_kv')), { timeout: 20000 })
    .toContain(fact);
  await call(0, question, fact);
  console.log('PASS same attested caller hears the first fact on a reworded second call');
  await cli('settings', 'install', 'set', 'callers.shared_memory', 'false');
  await call(1, question, unknown);
  console.log('PASS receptionist B cannot recall A with sharing off');
  await cli('settings', 'install', 'set', 'callers.shared_memory', 'true');
  await call(1, question, fact);
  console.log('PASS receptionist B recalls A with sharing on');
  const db = desks[0]?.db;
  if (!db) throw new Error('missing first desk');
  const snapshot = async () => ({
    local: await db.all('select * from adapter_kv'),
    shared: await memory.all('select * from adapter_kv'),
    conversations: await memory.all('select * from memory_conversations'),
    indexed: await memory.all('select * from conversation_index'),
    cards: await db.all('select * from card_updates'),
  });
  const before = await snapshot();
  for (const assurance of ['TN-Validation-Failed-A', null]) {
    await call(0, 'Please name my collection Scarlet Heron.', 'Thank you for telling me.', assurance);
    expect(await snapshot()).toEqual(before);
    console.log(`PASS ${assurance ? 'spoofed' : 'unvouched'} call writes no private memory`);
  }
  await call(0, question, fact);
  console.log('PASS attested caller still hears the original fact');
  const other = await serveDesks([SLUG]);
  await other.call(0, question, unknown);
  console.log('PASS same number in a second install knows nothing');
}, 360_000);
