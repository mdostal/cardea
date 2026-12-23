// PANT-2524: a model that cannot be used sounds to a caller like a bad line. The operator is told the cause in
// the adapter's fixed words, at the terminal and in the service's log, and `doctor` can be asked while
// Cardea runs.
import { type AddressInfo, createServer } from 'node:net';
import { type LlmAdapter, LlmError } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { toLlmError } from '../../src/adapters/llm/errors.js';
import { runDoctor } from '../../src/core/doctor.js';
import { runTalk } from '../../src/operations/interactive/talk.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { type FakeInstall, fakeInstall, MODEL_KEY, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone } from '../support/live-phone.js';

let install: FakeInstall | undefined;
let phone: LivePhone | undefined;
afterEach(async () => {
  await install?.close();
  await phone?.close();
  install = undefined;
  phone = undefined;
});

const SAID = 'The garden plan is urgent.';
const failing = (error: unknown): LlmAdapter => ({ id: 'llm.openai', generate: () => Promise.reject(error) });

describe('why the model did not answer (PANT-2524)', () => {
  it('cardea talk says the cause once and how to change it', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    h.script(failing(toLlmError('llm.openai', { type: 'http', status: 401 })));
    const out: string[] = [];
    async function* typed() {
      yield 'Hello, this is Riley.';
      yield SAID;
    }
    await runTalk(
      { slug: SLUG, home: h.home },
      { env: {}, write: (line) => void out.push(line), openStored: h.openTalk, lines: typed() },
    );
    const notes = out.filter((line) => line.startsWith('(for you: '));
    expect(notes).toEqual([
      '(for you: the model did not answer. llm.openai: the provider rejected the API key (HTTP 401). ' +
        `To change the model or its key: cardea settings wizard ${SLUG} llm)`,
    ]);
    // The caller hears what they heard before, and the note comes before it.
    expect(out.indexOf(notes[0] as string)).toBeLessThan(out.findIndex((line) => line.includes('took me too long')));
    expect(out.join('\n')).toContain('message taken');
    expect(out.join('\n')).not.toContain(MODEL_KEY);
  });

  it('a replayed script that runs out is no model to mend', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    const out: string[] = [];
    await runTalk(
      { slug: SLUG, home: h.home },
      {
        env: {},
        write: (line) => void out.push(line),
        openStored: (home, input) =>
          h.openTalk(home, { ...input, llm: failing(new LlmError('unavailable', false, 'the script ran out')) }),
        lines: (async function* () {
          yield SAID;
        })(),
      },
    );
    expect(out.join('\n')).not.toContain('(for you: ');
  });

  it('a phone call leaves the cause in the log of the service, and nothing that was said', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    // An adapter that throws something of its own is not quoted: it could hold a key or a caller's words.
    h.script(failing(new Error(`bad key ${MODEL_KEY} for ${SAID}`)));
    const call = await carrier.call();
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    relay.say(SAID);
    await waitFor(() => h.logged().includes('the model did not answer'));
    expect(h.logged()).toContain('the model adapter failed');
    await waitFor(() => relay.spoken().length >= 1);
    h.script(failing(new LlmError('rate_limit', true, 'llm.openai: no credit')));
    relay.say('Are you there?');
    await waitFor(() => h.logged().includes('llm.openai: no credit'));
    // What the caller heard, not only what the log says (PANT-2780): the apology, then the message line.
    await waitFor(() => relay.spoken().length >= 2);
    expect(relay.spoken()).toEqual([
      'Sorry, that took me too long. Could you say it once more?',
      expect.stringMatching(/^I am having trouble right now, so I will take a message for .+\.$/),
    ]);
    await call.hangUp();
    const lines = h
      .logged()
      .split('\n')
      .filter((line) => line.includes('the model did not answer'));
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ level: 40, receptionist: SLUG });
    expect(h.logged()).not.toContain(MODEL_KEY);
    expect(h.logged()).not.toContain('garden');
  });

  it('doctor calls the ports of the running service fine, and a port held by something else a failure', async () => {
    phone = await livePhone({ env: {} });
    const { h } = phone;
    const port = (url: string | undefined) => new URL(String(url)).port;
    const env = { CARDEA_PORT: port(phone.operatorUrl), CARDEA_PUBLIC_PORT: port(phone.publicUrl) };
    const ports = async (more: NodeJS.ProcessEnv = {}) =>
      (await runDoctor({ home: h.home, env: { ...env, ...more } })).filter(({ message }) => / port /.test(message));
    expect(await ports()).toMatchObject([
      { level: 'ok', message: expect.stringMatching(/operator port .* is held by Cardea, which is running/) },
      { level: 'ok', message: expect.stringMatching(/public port .* is held by Cardea, which is running/) },
    ]);
    // Cardea holds its own two ports, and no other: here the public port is another program's.
    const other = createServer();
    await new Promise<void>((resolve) => other.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const taken = String((other.address() as AddressInfo).port);
    expect(await ports({ CARDEA_PUBLIC_PORT: taken })).toMatchObject([
      { level: 'ok' },
      { level: 'fail', message: expect.stringContaining('is in use') },
    ]);
    await new Promise((resolve) => other.close(resolve));
    await h.started[0]?.close();
    h.started.splice(0);
    expect(await ports()).toMatchObject([{ level: 'ok' }, { level: 'ok' }]);
  });
});
