// S1.101: `cardea dev-phone` serves the phone channel's own handlers on a local listener, from a
// config file and environment secrets. A fake carrier reaches it over loopback HTTP and a real
// WebSocket, signing for the public address, and a whole call runs: screening, the dial to the
// configured number, the whisper accept and the outcome.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import type { OutcomeSink } from '../../src/contracts/index.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { runDevPhone } from '../../src/operations/interactive/dev-phone.js';
import {
  DEV_PHONE_TOKEN_ENV,
  type DevPhone,
  DevPhoneError,
  devPhoneBanner,
  parseDevPhoneConfig,
  parsePublicUrl,
  startDevPhone,
} from '../../src/phone/dev-launcher.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { cardea } from '../cli/helpers.js';
import { baseInput, FICTIONAL_E164 } from '../screening/fixtures.js';
import { FakeCarrier, findAll, OTHER_AUTH_TOKEN, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { FAKE_CALLER } from '../support/fake-relay.js';

const scratch = mkdtempSync(join(tmpdir(), 'cardea-dev-phone-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function configFile(name: string, contents: unknown): string {
  const file = join(scratch, name);
  writeFileSync(file, JSON.stringify(contents));
  return file;
}

type OutcomeEntry = Parameters<OutcomeSink['record']>[0];

const LOOPBACK = { host: '127.0.0.1', port: 0 };
const ENV = { [DEV_PHONE_TOKEN_ENV]: TEST_AUTH_TOKEN };

async function launch(decisions: Awaited<ReturnType<typeof fixtureDecisions>>, config: unknown = baseInput()) {
  const lines: string[] = [];
  const outcomes: OutcomeEntry[] = [];
  const phone = await startDevPhone(
    { config: configFile('screening.json', config), publicUrl: TEST_PUBLIC_URL },
    {
      env: ENV,
      write: (line) => lines.push(line),
      model: () => ({ llm: scriptedLlm(decisions), secrets: [], names: [] }),
      listen: LOOPBACK,
      outcomeSink: {
        async record(entry) {
          outcomes.push(entry);
        },
      },
    },
  );
  cleanups.push(() => phone.close());
  const transport = loopbackTransport(phone.localUrl);
  cleanups.push(() => transport.close());
  const carrier = new FakeCarrier({ transport, routeId: phone.routeId });
  return { phone, carrier, lines, outcomes };
}

describe('cardea dev-phone (S1.101)', () => {
  it('launcher serves the same handlers', async () => {
    const { phone, carrier, lines, outcomes } = await launch(await fixtureDecisions('fit-forward.convo.yaml'));
    expect(phone.localUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(phone.voiceWebhookUrl).toBe(`${TEST_PUBLIC_URL}/hooks/${phone.routeId}/voice`);
    expect(carrier.hookUrl('voice')).toBe(phone.voiceWebhookUrl);

    // Unsigned, or signed with another token: refused on the wire, and nothing starts.
    expect((await carrier.call({ send: { signature: null } })).answer).toMatchObject({ status: 403, body: '' });
    expect((await carrier.call({ send: { token: OTHER_AUTH_TOKEN } })).answer.status).toBe(403);
    expect(phone.channel.activeCalls()).toBe(0);

    // A whole call over HTTP and a WebSocket.
    const call = await carrier.call();
    expect(call.answer.status).toBe(200);
    expect(call.relayNode?.attrs.url).toBe(`wss://cardea.example.com/ws/${phone.routeId}/relay`);

    // The relay handshake is checked on the wire too.
    const unsigned = await call.connect({ signature: null });
    await waitFor(() => !unsigned.isOpen());
    expect(unsigned.sent).toEqual([]);

    const relay = await call.connect();
    for (const line of [
      'Hello, my name is Riley Sample.',
      'I am calling from Example Publishing.',
      'We have another phase of our current book design project, starting next month.',
    ]) {
      const before = relay.texts().length;
      relay.say(line);
      await waitFor(() => relay.texts().length > before);
    }
    await waitFor(() => relay.handoff() !== undefined && !relay.isOpen());
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'studio-desk' });

    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);
    expect(call.dial?.node.attrs.answerOnBridge).toBe('true');
    const operator = await call.operator({ kind: 'accept' });
    expect(operator.whisper?.twiml && findAll(operator.whisper.twiml, 'Gather')).toHaveLength(1);
    expect(operator.bridged).toBe(true);
    await waitFor(() => outcomes.length === 1);
    expect(outcomes[0]?.outcome).toEqual({ kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes' });
    await call.bridgedCallEnds();
    expect(phone.channel.activeCalls()).toBe(0);

    // The launcher printed the outcome line, and never the token or a number.
    expect(lines).toContain('forwarded to Studio desk');
    const printed = [...lines, ...devPhoneBanner(phone, TEST_PUBLIC_URL)].join('\n');
    expect(printed).toContain(phone.voiceWebhookUrl);
    expect(printed).not.toContain(TEST_AUTH_TOKEN);
    expect(printed).not.toContain(FICTIONAL_E164.slice(1));
    expect(printed).not.toContain(FAKE_CALLER.slice(1));

    // The address is the same on the next start with the same token, and differs for another.
    const again = await startDevPhone(
      { config: configFile('again.json', baseInput()), publicUrl: TEST_PUBLIC_URL },
      { env: ENV, write: () => {}, model: () => ({ llm: scriptedLlm([]), secrets: [], names: [] }), listen: LOOPBACK },
    );
    cleanups.push(() => again.close());
    expect(again.routeId).toBe(phone.routeId);
    const other = await startDevPhone(
      { config: configFile('other.json', baseInput()), publicUrl: TEST_PUBLIC_URL },
      {
        env: { [DEV_PHONE_TOKEN_ENV]: OTHER_AUTH_TOKEN },
        write: () => {},
        model: () => ({ llm: scriptedLlm([]), secrets: [], names: [] }),
        listen: LOOPBACK,
      },
    );
    cleanups.push(() => other.close());
    expect(other.routeId).not.toBe(phone.routeId);
  });

  it('a message call over the launcher, and closing hangs up what is left', async () => {
    const { phone, carrier, lines, outcomes } = await launch(await fixtureDecisions('no-fit-message.convo.yaml'), {
      screening: baseInput(),
      phone: { maxConcurrentCalls: 1, whisperAccept: false },
      speech: { greetingMode: 'silent', language: 'en-GB' },
    });
    const call = await carrier.call();
    expect(call.relayNode?.attrs.welcomeGreeting).toBeUndefined();
    expect(call.relayNode?.attrs.language).toBe('en-GB');
    expect((await carrier.call()).busy).toBe(true);

    const relay = await call.connect();
    relay.say('Hi, this is Jordan Example.');
    await waitFor(() => relay.texts().length === 1);

    await phone.close();
    await waitFor(() => !relay.isOpen());
    expect(phone.channel.activeCalls()).toBe(0);
    expect(outcomes).toHaveLength(1);
    expect(lines.some((line) => line.startsWith('message taken ('))).toBe(true);
  });

  it('names the fix when something is missing, and takes no secret as a flag', async () => {
    const config = configFile('ok.json', baseInput());
    const model = () => ({ llm: scriptedLlm([]), secrets: [], names: [] });
    const io = { env: ENV, write: () => {}, model, listen: LOOPBACK };

    await expect(startDevPhone({ config }, io)).rejects.toThrow(/--public-url <https-url>/);
    await expect(startDevPhone({ config, publicUrl: 'http://cardea.example.com' }, io)).rejects.toThrow(/https:\/\//);
    await expect(startDevPhone({ config, publicUrl: `${TEST_PUBLIC_URL}/hooks` }, io)).rejects.toThrow(DevPhoneError);
    await expect(startDevPhone({ publicUrl: TEST_PUBLIC_URL }, io)).rejects.toThrow(/--config <file>/);
    await expect(
      startDevPhone({ config: join(scratch, 'missing.json'), publicUrl: TEST_PUBLIC_URL }, io),
    ).rejects.toThrow(/cannot read --config/);
    await expect(startDevPhone({ config, publicUrl: TEST_PUBLIC_URL }, { ...io, env: {} })).rejects.toThrow(
      new RegExp(DEV_PHONE_TOKEN_ENV),
    );
    const strict = configFile('strict.json', { screening: baseInput(), phone: { forwardTo: '+13125550123' } });
    await expect(startDevPhone({ config: strict, publicUrl: TEST_PUBLIC_URL }, io)).rejects.toThrow(/phone/);

    expect(parsePublicUrl('https://cardea.example.com/')).toBe(TEST_PUBLIC_URL);
    expect(parseDevPhoneConfig(baseInput()).phone).toEqual({ maxConcurrentCalls: 3, whisperAccept: true });

    // Through the real program: errors on stderr, exit code 1, the model named from the environment.
    const noUrl = await cardea({}, 'dev-phone', '--config', config);
    expect(noUrl.exitCode).toBe(1);
    expect(noUrl.err).toContain('--public-url <https-url>');
    const noToken = await cardea({}, 'dev-phone', '--config', config, '--public-url', TEST_PUBLIC_URL);
    expect(noToken.exitCode).toBe(1);
    expect(noToken.err).toContain(DEV_PHONE_TOKEN_ENV);
    const noModel = await cardea(ENV, 'dev-phone', '--config', config, '--public-url', TEST_PUBLIC_URL);
    expect(noModel.exitCode).toBe(1);
    expect(noModel.err).toContain('CARDEA_TALK_PROVIDER');
    expect(noModel.err).not.toContain(TEST_AUTH_TOKEN);
  });

  it('runDevPhone prints where to point the carrier and stops on its signal', async () => {
    const lines: string[] = [];
    const stop = new AbortController();
    let started: DevPhone | undefined;
    const running = runDevPhone(
      { config: configFile('run.json', baseInput()), publicUrl: TEST_PUBLIC_URL },
      {
        env: ENV,
        write: (line) => lines.push(line),
        signal: stop.signal,
        model: () => ({ llm: scriptedLlm([]), secrets: [], names: [] }),
        listen: LOOPBACK,
        onStarted: (phone) => {
          started = phone;
        },
      },
    );
    await waitFor(() => started !== undefined);
    expect(lines.join('\n')).toContain(started?.voiceWebhookUrl);
    expect(lines.join('\n')).toMatch(/voice webhook/);
    expect((await fetch(`${started?.localUrl}/_cardea/ping`)).status).toBe(200);
    stop.abort();
    await running;
    await expect(fetch(`${started?.localUrl}/_cardea/ping`)).rejects.toThrow();
  });

  it('is a hidden command on the parity exclusion list, with two flags and no secret among them', () => {
    const exclusion = COMMAND_EXCLUSIONS.find((entry) => entry.command === 'dev-phone');
    expect(exclusion?.reason).toMatch(/development aid/);

    const program = createProgram({
      registry: operations,
      services: cliServices(),
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const command = program.commands.find((c) => c.name() === 'dev-phone');
    expect(command?.options.map((o) => o.long)).toEqual(['--config', '--public-url']);
    expect(program.helpInformation()).not.toContain('dev-phone');
    expect(program.helpInformation()).toContain('talk');
  });
});
