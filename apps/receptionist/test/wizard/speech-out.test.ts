// PANT-2511, 4 and 5: a voice for finished audio is set up with `settings wizard`, later and by a person.
// It can copy the key the receptionist's model already holds, and the key is in the secret store only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Answers, encodeSecretKey, parseSecretKey, Secret, type TtsAdapter } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { operations } from '../../src/operations/index.js';
import { settingsAdapterOperation, settingsWizardOperation } from '../../src/operations/ops/settings.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fakeSpeech, SPEECH_KEY, saying } from '../support/fake-speech.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { files, plainAnswers, request, type SetupHome, secretsEnv, setupHome } from './setup-support.js';
import { scriptedPrompter } from './support.js';

const SLUG = 'studio';
const VOICE = { id: 'tts.openai', settings: { model: 'gpt-4o-mini-tts', voice: 'nova' } };
const WIZARD = ['settings', 'wizard', SLUG, 'tts'];
const line = (adapter: string) => `${encodeSecretKey(parseSecretKey(`${SLUG}/${adapter}/API_KEY`))}=${SPEECH_KEY}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function withModel(adapter: 'llm.openai' | undefined): Promise<SetupHome> {
  const h = setupHome();
  const model: Answers =
    adapter === undefined ? {} : { 'where.skip': false, 'adapters.llm': adapter, [`${adapter}.model`]: 'gpt-5.4-mini' };
  const secrets = adapter === undefined ? undefined : { [`${adapter}.API_KEY`]: Secret.of(SPEECH_KEY) };
  const made = await h.services.initInstance(h.home, request({ ...plainAnswers(SLUG), ...model }, secrets));
  expect(made).toMatchObject({ ok: true });
  return h;
}

const chosen = async (h: SetupHome) => ((await h.settings(SLUG)).adapters as Record<string, unknown>).tts;

/** The wizard at a terminal, answered with `replies`. */
function atTerminal(h: SetupHome, replies: Parameters<typeof scriptedPrompter>[0]) {
  const prompter = scriptedPrompter(replies);
  const run = h.run(WIZARD, (answers, scope) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers, ...(scope ? { scope } : {}) }),
  );
  return { prompter, run };
}

it('a model key already stored is copied, and the receptionist speaks with it', async () => {
  const h = await withModel('llm.openai');
  // First setup said nothing about it.
  expect(await chosen(h)).toBeNull();

  const { prompter, run } = atTerminal(h, {
    'adapters.tts': VOICE.id,
    'tts.openai.voice': 'nova',
    'tts.openai.reuse_model_account': true,
  });
  const done = await run;
  expect(done.err).toBe('');
  expect(done.code).toBe(0);
  expect(prompter.asked).toEqual([
    'adapters.tts',
    'tts.openai.model',
    'tts.openai.voice',
    'tts.openai.reuse_model_account',
  ]);
  expect(await chosen(h)).toEqual(VOICE);
  expect(secretsEnv(h.home).split('\n')).toEqual(expect.arrayContaining([line('llm.openai'), line('tts.openai')]));

  const provider = fakeSpeech(503);
  vi.stubGlobal('fetch', provider.fetch);
  const runtime = h.mechanism.open(h.home);
  try {
    const voice = await runtime.resolver.get(SLUG, 'tts');
    if (!voice.ok) throw new Error(voice.reason);
    const spoken = await (voice.instance as TtsAdapter).speak(saying());
    expect(spoken.format).toBe('mp3');
  } finally {
    await runtime.close();
  }
  expect(provider.requests.at(-1)?.body).toMatchObject({ voice: 'nova' });
  expect(provider.requests.at(-1)?.authorization).toBe(`Bearer ${SPEECH_KEY}`);

  // The key is in the secret store and in nothing that was shown, stored or audited.
  const holders = files(h.home).filter((file) => readFileSync(join(h.home, file)).includes(SPEECH_KEY));
  expect(holders).toEqual([SECRETS_FILE]);
  const audits = JSON.stringify([await h.audit(SLUG), await h.systemAudit()]);
  for (const text of [done.out, prompter.shown.join('\n'), audits]) expect(text).not.toContain(SPEECH_KEY);
});

it('without a model key to copy, it says so, and a typed key works', async () => {
  const h = await withModel(undefined);
  const copied = await atTerminal(h, { 'adapters.tts': VOICE.id, 'tts.openai.reuse_model_account': true }).run;
  expect(copied.code).toBe(1);
  expect(copied.err).toContain('tts.openai uses llm.openai.API_KEY, which was not given');
  expect(await chosen(h)).toBeNull();

  const typed = atTerminal(h, {
    'adapters.tts': VOICE.id,
    'tts.openai.voice': 'nova',
    'tts.openai.API_KEY': SPEECH_KEY,
  });
  expect((await typed.run).code).toBe(0);
  expect(typed.prompter.asked.at(-1)).toBe('tts.openai.API_KEY');
  expect(await chosen(h)).toEqual(VOICE);
  expect(secretsEnv(h.home).split('\n')).toContain(line('tts.openai'));
});

it('a client of the API or MCP can only ask for it', async () => {
  const h = await withModel('llm.openai');
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services });
  for (const surface of ['api', 'mcp'] as const) {
    const choice = { slug: SLUG as never, capability: 'tts', adapter: VOICE.id, settings: VOICE.settings };
    expect(
      (await gateApprovalRequired({ op: settingsAdapterOperation, input: choice, surface, approvals })).gated,
    ).toBe(true);
    const answers = {
      slug: SLUG as never,
      capability: 'tts',
      'adapters.tts': VOICE.id,
      'tts.openai.reuse_model_account': true,
    };
    expect(
      (await gateApprovalRequired({ op: settingsWizardOperation, input: answers, surface, approvals })).gated,
    ).toBe(true);
  }
  expect(await chosen(h)).toBeNull();
  expect(secretsEnv(h.home)).not.toContain(line('tts.openai'));
});
