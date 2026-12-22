// PANT-2794: memory.mnemosyne calls /v1/spaces/... for everything, so the wizard offers it only where
// a Mnemosyne server with install spaces answers. A server that answers /health alone (Mnemosyne
// before PANT-2576) is not enough. Both servers here are real HTTP servers on this machine.
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mnemosyneSpacesHere, probeMnemosyneSpaces } from '../../src/adapters/memory/mnemosyne/index.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { scriptedPrompter } from '../wizard/support.js';

interface FakeMnemosyne {
  url: string;
  paths: string[];
  server: Server;
}

/** A server that answers /health, and /v1/spaces with 401 only when `spaces` is set. */
async function fakeMnemosyne(spaces: boolean | 'catch-all'): Promise<FakeMnemosyne> {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? '');
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    } else if (spaces === 'catch-all' || (spaces && req.url === '/v1/spaces')) {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"key required"}');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, paths, server };
}

let healthOnly: FakeMnemosyne;
let withSpaces: FakeMnemosyne;
beforeAll(async () => {
  healthOnly = await fakeMnemosyne(false);
  withSpaces = await fakeMnemosyne(true);
});
afterAll(async () => {
  for (const fake of [healthOnly, withSpaces]) await new Promise((done) => fake.server.close(done));
});

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

// The probe's 500 ms default loses to a busy host: the fake server shares this process's event loop,
// so a long stall fires the abort timer before the reply is read (PANT-3260). Tests that expect
// spaces give it a deadline that holds under load; the CLI path reads it from the environment.
const PROBE_TIMEOUT = { CARDEA_MNEMOSYNE_PROBE_TIMEOUT_MS: '10000' };

/** Blocks this process's event loop, as a loaded host does. */
function stall(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy wait
  }
}

const STACK = {
  slug: 'studio',
  brand: 'Example Studio',
  blurb: 'Design consulting.',
  type: 'incoming-calls',
  'stack.recommended': false,
};

/** The memory choices the wizard offers on this machine, in order, through the real composition. */
async function memoryChoices(env: NodeJS.ProcessEnv): Promise<readonly string[]> {
  const registry = createAdapterMechanism({ env }).registry;
  const plan = buildWizardPlan(registry, presetOf(STACK), STACK, undefined, {
    mnemosyneSpaces: await mnemosyneSpacesHere(env),
  });
  const step = plan.steps.find((candidate) => candidate.id === 'adapters.memory');
  return step?.fields[0]?.choices ?? [];
}

/** The memory adapter `cardea settings show` reports for the receptionist. */
async function memoryOf(h: FakeInstall): Promise<string | undefined> {
  const shown = await h.run(['settings', 'show', SLUG]);
  return /^memory\s+(memory\.[a-z]+)/m.exec(shown.out)?.[1];
}

describe('memory.mnemosyne waits for Mnemosyne spaces (PANT-2794)', () => {
  it('the probe needs /v1/spaces, not only /health', async () => {
    expect(await probeMnemosyneSpaces(healthOnly.url)).toBe(false);
    expect(healthOnly.paths).toContain('/health');
    expect(healthOnly.paths).toContain('/v1/spaces');
    expect(await probeMnemosyneSpaces(withSpaces.url, { timeoutMs: 10_000 })).toBe(true);
    // Nothing answering is no Mnemosyne.
    const gone = await fakeMnemosyne(true);
    await new Promise((done) => gone.server.close(done));
    expect(await probeMnemosyneSpaces(gone.url)).toBe(false);
  });

  it('the probe deadline from CARDEA_MNEMOSYNE_PROBE_TIMEOUT_MS survives a stalled host', async () => {
    const env = { CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: withSpaces.url, ...PROBE_TIMEOUT };
    const probe = mnemosyneSpacesHere(env);
    setImmediate(() => stall(700));
    expect(await probe).toBe(true);
    // An unusable value keeps the default instead of disabling the deadline.
    expect(await mnemosyneSpacesHere({ ...env, CARDEA_MNEMOSYNE_PROBE_TIMEOUT_MS: 'soon' })).toBe(true);
  });

  it('withholds Mnemosyne when even unknown routes require a key', async () => {
    const guarded = await fakeMnemosyne('catch-all');
    try {
      const choices = await memoryChoices({ CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: guarded.url });
      expect(choices).toContain('memory.builtin');
      expect(choices).not.toContain('memory.mnemosyne');
    } finally {
      await new Promise((done) => guarded.server.close(done));
    }
  });

  it('under CARDEA_TEST nothing is probed unless a test names the server', async () => {
    const before = withSpaces.paths.length;
    expect(await mnemosyneSpacesHere({ CARDEA_TEST: '1' })).toBe(false);
    expect(withSpaces.paths.length).toBe(before);
  });

  it('the wizard does not offer memory.mnemosyne when only /health answers, and says why', async () => {
    const choices = await memoryChoices({ CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: healthOnly.url });
    expect(choices).toContain('memory.builtin');
    expect(choices).not.toContain('memory.mnemosyne');

    const registry = createAdapterMechanism({ env: {} }).registry;
    const plan = buildWizardPlan(registry, presetOf(STACK), STACK, undefined, { mnemosyneSpaces: false });
    const step = plan.steps.find((candidate) => candidate.id === 'adapters.memory');
    expect(step?.help ?? '').not.toContain('Mnemosyne');
    const settings = buildWizardPlan(registry, presetOf(STACK), STACK, 'memory');
    expect(settings.steps.find((s) => s.id === 'adapters.memory')?.help).toContain(
      'Shared team memory (Mnemosyne) is unavailable',
    );
  });

  it('the wizard offers memory.mnemosyne first when the spaces route answers', async () => {
    const choices = await memoryChoices({ CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: withSpaces.url, ...PROBE_TIMEOUT });
    expect(choices[0]).toBe('memory.mnemosyne');
    expect(choices).toContain('memory.builtin');
  });

  it('a receptionist that already uses memory.mnemosyne still sees it in settings', () => {
    const registry = createAdapterMechanism({ env: {} }).registry;
    const preset = { ...presetOf(STACK), current: { memory: 'memory.mnemosyne' } };
    const plan = buildWizardPlan(registry, preset, STACK, 'memory', { mnemosyneSpaces: false });
    const step = plan.steps.find((candidate) => candidate.id === 'adapters.memory');
    expect(step?.fields[0]?.choices).toContain('memory.mnemosyne');
  });

  it('cardea init refuses an answers file naming memory.mnemosyne when the server has no spaces', async () => {
    install = fakeInstall({ env: { CARDEA_MNEMOSYNE_URL: healthOnly.url } });
    const h = install;
    const before = healthOnly.paths.length;
    const result = await h.run([
      'init',
      '--answers',
      h.answersFile({ ...NO_PHONE, 'stack.recommended': false, 'adapters.memory': 'memory.mnemosyne' }),
    ]);
    expect(result.err).toContain('adapters.memory must be one of');
    expect(result.err).not.toMatch(/one of:[^\n]*memory\.mnemosyne/);
    // The CLI asked the real server, not a stub.
    expect(healthOnly.paths.slice(before)).toEqual(['/health', '/v1/spaces']);
  });

  it('cardea init applies an answers file naming memory.mnemosyne when the server has spaces', async () => {
    install = fakeInstall({ env: { CARDEA_MNEMOSYNE_URL: withSpaces.url, ...PROBE_TIMEOUT } });
    const h = install;
    const keyFile = `${h.scratch}/space.key`;
    writeFileSync(keyFile, 'SENTINEL-SPACE-KEY-0000000000000000\n', { mode: 0o600 });
    const result = await h.run([
      'init',
      '--answers',
      h.answersFile({
        ...NO_PHONE,
        'stack.recommended': false,
        'adapters.memory': 'memory.mnemosyne',
        'memory.mnemosyne.base_url': withSpaces.url,
        'memory.mnemosyne.SPACE_KEY_FILE': keyFile,
      }),
    ]);
    expect(result.err).not.toContain('Setup failed');
    expect(result.err).not.toContain('must be one of');
    expect(await memoryOf(h)).toBe('memory.mnemosyne');
    expect(h.printed()).not.toContain('SENTINEL-SPACE-KEY');
  });

  it('cardea settings wizard switches memory to memory.mnemosyne when the server has spaces', async () => {
    install = fakeInstall({ env: { CARDEA_MNEMOSYNE_URL: withSpaces.url, ...PROBE_TIMEOUT } });
    const h = install;
    const init = await h.run(['init', '--answers', h.answersFile({ ...NO_PHONE, 'stack.recommended': false })]);
    expect(init.err).not.toContain('Setup failed');
    expect(await memoryOf(h)).toBe('memory.builtin');

    const prompter = scriptedPrompter({
      'adapters.memory': 'memory.mnemosyne',
      'memory.mnemosyne.base_url': withSpaces.url,
      'memory.mnemosyne.SPACE_KEY': 'SENTINEL-SPACE-KEY-0000000000000000',
    });
    // A refused choice is asked again; stop after a few so a regression fails instead of looping.
    const problem = prompter.problem;
    prompter.problem = (lines) => {
      problem(lines);
      if (prompter.problems.length > 3) throw new Error(`refused: ${prompter.problems.join(' ')}`);
    };
    const env = { CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: withSpaces.url, ...PROBE_TIMEOUT };
    const switched = await h.run(['settings', 'wizard', SLUG, 'memory'], {
      collect: (answers, scope) =>
        collectAnswers({
          registry: h.registry,
          prompter,
          answers,
          ...(scope ? { scope } : {}),
          mnemosyneSpaces: () => mnemosyneSpacesHere(env),
        }),
    });
    expect(prompter.problems).toEqual([]);
    expect(switched.err, switched.out).not.toContain('must be one of');
    expect(await memoryOf(h)).toBe('memory.mnemosyne');
  });
});
