import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { resolveHome } from '../../src/home/resolve.js';
import { readOperatorToken } from '../../src/home/token.js';
import { TEST_HOME_MARKER } from '../../src/testing/pack.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { SENTINEL_SID } from '../support/fake-twilio-http.js';
import { freePort } from '../support/free-port.js';
import { operatorClient, sayAll, until } from '../support/live-phone.js';
import { fakeCarrierServer, stubModelServer } from '../support/pack-servers.js';
import { ptyCommand } from '../support/script-pty.js';
import { conversationFixture } from '../support/scripted-conversation.js';

const cli = 'apps/receptionist/dist/cli/main.js';
const forward = '+442079460123';
const down = '\x1b[B';
const slug = 'studio';
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
});

async function step<T>(name: string, run: () => Promise<T>) {
  const start = performance.now();
  const result = await run();
  process.stdout.write(`${name} ${((performance.now() - start) / 1000).toFixed(2)}s\n`);
  return result;
}

// script supplies a real PTY. Wait for each complete Clack prompt, then take the
// displayed default unless the scenario specifies a keystroke. Never log secrets.
async function terminal(env: NodeJS.ProcessEnv, command: string, answers: Record<string, string | string[]>) {
  /** The keystrokes for a question, used once each; a list is for a question asked several times. */
  const next = (label: string): string => {
    const given = answers[label];
    if (!Array.isArray(given) || given.length <= 1) delete answers[label];
    return (Array.isArray(given) ? given.shift() : given) ?? '';
  };
  const child = spawn(...ptyCommand(`stty cols 180 rows 48 && exec node ${cli} ${command}`), {
    env: { ...env, TERM: 'xterm-256color' },
    timeout: 60000,
  });
  let screen = '',
    last = '',
    count = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    screen += chunk;
    const text = stripVTControlCharacters(screen).replaceAll('\r', '');
    const match = /◆ {2}(.+)\n[^◆]*└/.exec(text);
    if (!match) return;
    last = match[1]?.trim() ?? '';
    screen = '';
    const codeMatch = /^Type "([A-Z0-9]+)" to apply this change:$/.exec(last);
    const answer = codeMatch && answers['approve-code'] === '__code__' ? codeMatch[1] : next(last);
    if (codeMatch && answers['approve-code'] === '__code__') delete answers['approve-code'];
    child.stdin.write(++count > 65 ? '\x03' : `${answer}\r`);
  });
  const [code] = await once(child, 'close');
  expect(Object.keys(answers), last).toEqual([]);
  expect(child.killed, last).toBe(false);
  expect(code, last).toBe(0);
}

it('runs a new phone desk through the built CLI', async () => {
  const home = mkdtempSync(join(tmpdir(), 'operator-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const rest = await fakeCarrierServer();
  cleanup.push(() => rest.close());
  const model = await stubModelServer();
  cleanup.push(() => model.close());
  const pack = join(home, 'pack.json');
  writeFileSync(join(home, TEST_HOME_MARKER), '');
  writeFileSync(pack, JSON.stringify({ v: 1, carrier: rest.url, publicUrl: TEST_PUBLIC_URL }));
  const port = await freePort();
  let publicPort = await freePort();
  while (publicPort === port) publicPort = await freePort();
  const env = {
    ...process.env,
    CARDEA_HOME: home,
    CARDEA_TEST_PACK: pack,
    CARDEA_PORT: String(port),
    CARDEA_PUBLIC_PORT: String(publicPort),
  };
  const run = async (...args: string[]) =>
    (await promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 60000 })).stdout;
  await step('phone wizard', async () => {
    await terminal(env, 'setup', {
      "Assistant's name": 'Nora',
      'Business or personal name': 'Studio',
      Type: down,
      // The model, then the phone. Enter would skip the phone; this person sets it up (PANT-3162). With a phone,
      // Enter then sets up "Where it runs".
      'What would you like to do next?': 'n',
      'Skip for now?': ['n', 'n'],
      'Answer a phone number?': 'y',
      Carrier: down,
      'Account SID (Enter: give it later)': SENTINEL_SID,
      'Auth Token (Enter: give it later)': TEST_AUTH_TOKEN,
      // The key check (PANT-3360) has no answer from the test pack; this person keeps what they typed.
      'Type the keys again?': 'n',
      'Area code': '415',
      // Suggested with a phone; this machine has no service manager to start it.
      'Start Cardea when this computer turns on?': 'n',
      'Where the model runs': down,
      'Address of the model server': `\x15${model.url}/v1`,
      'Who should reach you': 'Has a project starting within three months',
      'Number to ring (optional)': forward,
      'Record call audio?': 'n',
      'Type +14155550100 to buy it (it is charged monthly by the carrier)': '+14155550100',
    });
    expect(rest.twilio.calls('incoming.create')).toHaveLength(1);
  });
  await step('doctor', async () => {
    const before = model.warmed;
    expect(await run('doctor', '--probe-model')).toContain('Local model answered');
    expect(model.warmed - before).toBe(1);
  });
  const carrier = await step('start', async () => {
    const server = spawn(process.execPath, [cli, 'start'], { env, stdio: 'ignore' });
    cleanup.push(async () => {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const closed = once(server, 'close');
      server.kill();
      const timer = setTimeout(() => server.kill('SIGKILL'), 10000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    });
    await waitFor(() => rest.twilio.calls('incoming.update').length > 0 || server.exitCode !== null, 60000);
    expect(server.exitCode).toBeNull();
    const voice = String(rest.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    const routeId = voice.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
    const transport = loopbackTransport(`http://127.0.0.1:${publicPort}`);
    cleanup.push(() => transport.close());
    const phone = new FakeCarrier({ transport, routeId });
    expect(phone.hookUrl('voice')).toBe(voice);
    return phone;
  });

  async function screen(name: string, from: string) {
    const script = await loadConvoScript(conversationFixture(name));
    model.script(
      script.model.map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    const call = await carrier.call({ from });
    expect(call.answer.status).toBe(200);
    const relay = await call.connect();
    const before = model.asked.length;
    await sayAll(relay, script.caller);
    await waitFor(() => !relay.isOpen());
    expect(model.asked.length - before).toBe(script.caller.length);
    await call.sessionEnded();
    return call;
  }

  await step('whisper accept', async () => {
    const call = await screen('fit-forward.convo.yaml', '+14155550121');
    expect(call.dial?.number.text).toBe(forward);
    const result = await call.operator({ kind: 'accept' });
    expect(result.whisper?.status).toBe(200);
    expect(result.pressed?.status).toBe(200);
    expect(result.bridged).toBe(true);
    await call.bridgedCallEnds();
  });
  await step('message', async () => {
    const call = await screen('no-fit-message.convo.yaml', '+14155550122');
    expect(call.dial).toBeUndefined();
    const messages = await run('messages', 'list', slug);
    expect(messages).toContain('Jordan Example');
    expect(messages).toContain('supplier discount offer');
  });
  await step('no answer', async () => {
    const call = await screen('fit-forward.convo.yaml', '+14155550123');
    expect((await call.operator({ kind: 'unreached', status: 'no-answer' })).bridged).toBe(false);
    expect(call.relayParameters).toEqual({ mode: 'message_only' });
    model.script([
      {
        say: 'I will pass that on.',
        facts: { name: 'Riley Sample' },
        action: { type: 'take_message', message: { callerName: 'Riley Sample', reason: 'book project callback' } },
      },
    ]);
    const relay = await call.connect();
    await sayAll(relay, ['Please call back about the book project.']);
    await waitFor(() => !relay.isOpen());
    expect(relay.handoff()?.kind).toBe('message');
    await call.sessionEnded();
    expect(await run('messages', 'list', slug)).toContain('book project callback');
  });

  const token = readOperatorToken(resolveHome({ env })).reveal();
  const client = operatorClient(`http://127.0.0.1:${port}`, token);
  async function api(name: string, input: Record<string, unknown>, status = 200) {
    const answer = await client.confirmed(name, { slug, ...input });
    expect(answer.status, name).toBe(status);
    return answer.body.data;
  }
  await step('operator takeover', async () => {
    const call = await carrier.call({ from: '+14155550124' });
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    let session_id = '';
    await until(async () => {
      session_id = (await api('calls.live.list', {})).sessions[0]?.session_id;
      return Boolean(session_id);
    });
    expect((await api('calls.live.take', { session_id })).mode).toBe('operator');
    const line = 'Robin here, good morning.';
    await api('calls.live.say', { session_id, line });
    await waitFor(() => relay.texts().some((t) => t.token === line));
    expect((await api('calls.live.end', { session_id })).ended).toBe(true);
    await waitFor(() => !relay.isOpen());
    await call.sessionEnded();
  });
  await step('terminal approval', async () => {
    const key = 'response_rules.may_respond';
    const current = async () =>
      (await api('settings.show', {})).settings.find((s: { setting: string }) => s.setting === key)?.value;
    expect(await current()).toBe(false);
    const { pending_approval } = await api('settings.set', { key, value: 'true' }, 202);
    expect(await current()).toBe(false);
    const id = pending_approval.id;
    expect(id).toMatch(/^[a-zA-Z0-9_-]+$/);
    await expect(run('approve', id)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('interactive terminal'),
    });
    expect(await current()).toBe(false);
    await terminal(env, `approve ${id}`, { 'approve-code': '__code__' });
    expect(await current()).toBe(true);
  });
  await step('doctor with model offline', async () => {
    await model.close();
    await expect(run('doctor', '--probe-model')).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('Local model did not answer'),
    });
  });
});
