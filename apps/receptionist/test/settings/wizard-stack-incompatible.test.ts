// S11.27: a piece that cannot run beside an earlier choice is refused with the reason, and the
// earlier choice is kept. Three pairs: LiveKit voice beside a phone number, a voice key copied from a
// model that is not the one chosen, and a model that a piece chosen earlier copies its key from.
import { expect, it } from 'vitest';
import type { OperationServices } from '../../src/operations/types.js';
import { parseSlug } from '../../src/store/slug.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fakeInstall, SLUG } from '../support/fake-providers.js';
import { secretsEnv, setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

const LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';

/** The stored adapter id of each capability of a settings document. */
function adapterIds(settings: Record<string, unknown>): Record<string, string | null> {
  const adapters = settings.adapters as Record<string, { id: string } | null>;
  return Object.fromEntries(Object.entries(adapters).map(([capability, adapter]) => [capability, adapter?.id ?? null]));
}

/** The adapter of each capability as `settings show` lists it. */
async function shownAdapters(h: {
  services: OperationServices;
  home: Parameters<OperationServices['showSettings']>[0];
}) {
  const slug = parseSlug(SLUG);
  if (!slug.ok) throw new Error(slug.reason);
  const shown = await h.services.showSettings(h.home, slug.slug);
  if (!shown.ok) throw new Error(shown.reason);
  return Object.fromEntries(shown.adapters.map(({ capability, adapter }) => [capability, adapter]));
}

it('S11.27 LiveKit voice is refused beside a phone number, and the carrier speech runtime is kept', async () => {
  const h = fakeInstall();
  try {
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    const before = await shownAdapters(h);
    expect(before).toMatchObject({ voice_runtime: 'voice_runtime.carrier_speech', channel: 'channel.phone-twilio' });

    // The operator picks LiveKit first; the refusal names the reason, and the next answer keeps the
    // runtime the phone number needs.
    const prompter = scriptedPrompter({
      'adapters.voice_runtime': ['voice_runtime.livekit', 'voice_runtime.carrier_speech'],
    });
    const change = await h.run(['settings', 'wizard', SLUG, 'voice_runtime'], {
      collect: (answers, scope) =>
        collectAnswers({ registry: h.registry, prompter, answers, ...(scope ? { scope } : {}) }),
    });
    expect(change.err).toBe('');
    expect(prompter.problems).toHaveLength(1);
    expect(prompter.problems[0]).toContain('voice_runtime.livekit cannot run beside channel.phone-twilio (channel)');
    expect(prompter.problems[0]).toContain('a phone number needs carrier speech');
    expect(prompter.problems[0]).toContain('The earlier choice is kept.');
    // LiveKit's own questions were never asked: the choice was refused before them.
    expect(prompter.asked.some((key) => key.startsWith('voice_runtime.livekit.'))).toBe(false);

    const after = await shownAdapters(h);
    expect(after).toEqual(before);
  } finally {
    await h.close();
  }
});

it('S11.27 a voice runtime that copies the key of another model than the chosen one is refused, and the model is kept', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...IDENTITY,
    'phone.skip': true,
    'where.skip': true,
    'integrations.skip': true,
    'character.skip': true,
    'stack.recommended': false,
    // The model is chosen first in "How it is built": a server on this machine, no OpenAI key.
    'adapters.llm': 'llm.openai-compatible',
    'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
    'adapters.voice_runtime': 'voice_runtime.livekit',
    // Copying the OpenAI model key is refused: there is none. Then a key of its own is pasted.
    'voice_runtime.livekit.reuse_model_for_speech': [true, false],
    'voice_runtime.livekit.OPENAI_API_KEY': ['', 'placeholder-speech-key'],
    'voice_runtime.livekit.fetch_server': true,
  });
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);

  expect(prompter.problems).toEqual([
    'voice_runtime.livekit.speech_key: voice_runtime.livekit copies the key of llm.openai, but the conversation model is llm.openai-compatible: paste a key for voice_runtime.livekit instead, or choose llm.openai as the conversation model.',
  ]);
  const stored = adapterIds(await h.settings('studio'));
  expect(stored).toMatchObject({ llm: 'llm.openai-compatible', voice_runtime: 'voice_runtime.livekit' });
});

it('S11.27 a model is refused when a piece chosen earlier copies the key of another, and that piece is kept', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...IDENTITY,
    // Browser voice only: LiveKit is chosen in the phone section and copies the OpenAI model key.
    'phone.skip': false,
    'reach.phone': false,
    'reach.browser_voice': true,
    'voice_runtime.livekit.reuse_model_for_speech': true,
    'voice_runtime.livekit.fetch_server': true,
    'where.skip': true,
    'integrations.skip': true,
    'character.skip': true,
    'stack.recommended': false,
    // A model that cannot give LiveKit the key is refused; the OpenAI model is then chosen.
    'adapters.llm': ['llm.openai-compatible', 'llm.openai'],
    'model.skip': true,
    'llm.openai.API_KEY': 'placeholder-model-key',
  });
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);

  expect(prompter.problems).toEqual([
    'adapters.llm: voice_runtime.livekit copies the key of llm.openai, so the conversation model must be llm.openai; llm.openai-compatible cannot run beside it. The earlier choice is kept.',
  ]);
  // The local model's own questions were never asked.
  expect(prompter.asked.some((key) => key.startsWith('llm.openai-compatible.'))).toBe(false);
  const stored = adapterIds(await h.settings('studio'));
  expect(stored).toMatchObject({ llm: 'llm.openai' });
  // The speech key is the model key, copied once both were set.
  expect(secretsEnv(h.home)).toContain('CARDEA_SECRET__STUDIO__VOICE_URUNTIME_PLIVEKIT__OPENAI_API_KEY=');
});
