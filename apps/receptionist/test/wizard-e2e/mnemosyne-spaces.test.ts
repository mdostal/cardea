// PANT-2794: memory.mnemosyne calls /v1/spaces/... for everything, so the wizard offers it only where
// a Mnemosyne server with install spaces answers. A server that answers /health alone (Mnemosyne
// before PANT-2576) is not enough. Both servers here are real HTTP servers on this machine.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mnemosyneSpacesHere, probeMnemosyneSpaces } from '../../src/adapters/memory/mnemosyne/index.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

interface FakeMnemosyne {
  url: string;
  paths: string[];
  server: Server;
}

/** A server that answers /health, and /v1/spaces with 401 only when `spaces` is set. */
async function fakeMnemosyne(spaces: boolean): Promise<FakeMnemosyne> {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? '');
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    } else if (spaces && req.url?.startsWith('/v1/spaces')) {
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

describe('memory.mnemosyne waits for Mnemosyne spaces (PANT-2794)', () => {
  it('the probe needs /v1/spaces, not only /health', async () => {
    expect(await probeMnemosyneSpaces(healthOnly.url)).toBe(false);
    expect(healthOnly.paths).toContain('/health');
    expect(healthOnly.paths).toContain('/v1/spaces');
    expect(await probeMnemosyneSpaces(withSpaces.url)).toBe(true);
    // Nothing answering is no Mnemosyne.
    const gone = await fakeMnemosyne(true);
    await new Promise((done) => gone.server.close(done));
    expect(await probeMnemosyneSpaces(gone.url)).toBe(false);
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
    expect(step?.help).toContain('memory.mnemosyne is not offered');
  });

  it('the wizard offers memory.mnemosyne first when the spaces route answers', async () => {
    const choices = await memoryChoices({ CARDEA_TEST: '1', CARDEA_MNEMOSYNE_URL: withSpaces.url });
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
});
