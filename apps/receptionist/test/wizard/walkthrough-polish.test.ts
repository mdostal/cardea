// PANT-3321: the 22 Dec walkthrough. With browser voice chosen and no phone, the review says the browser
// does the listening and speaking instead of "Not needed"; and the local voice server question takes the
// pinned download by default wherever a pinned release exists (Linux), since a "no" there is refused.
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { hasPinnedServer, LIVEKIT_SERVER_PINS } from '../../src/adapters/voice-runtime/livekit/pins.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { ADAPTER_FIELD_DEFAULTS } from '../../src/wizard/adapter-defaults.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { setupHome } from './setup-support.js';
import { IDENTITY, scriptedPrompter } from './support.js';

const BROWSER_VOICE = {
  ...IDENTITY,
  'phone.skip': false,
  'reach.phone': false,
  'reach.browser_voice': true,
  'voice_runtime.livekit.reuse_model_for_speech': false,
  'voice_runtime.livekit.OPENAI_API_KEY': 'placeholder-speech-key',
  'voice_runtime.livekit.fetch_server': true,
  'where.skip': false,
  'adapters.llm': 'llm.google',
  'llm.google.API_KEY': 'placeholder-model-key',
} satisfies Answers;

describe('PANT-3321 walkthrough polish', () => {
  it('the review names browser voice for listening and speaking, not "Not needed"', async () => {
    const h = setupHome();
    const prompter = scriptedPrompter(BROWSER_VOICE);
    const result = await h.run(['setup'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    const voice = prompter.shown.filter((line) => line.startsWith('Voice · '));
    expect(voice).toEqual([
      'Voice · Listening and speaking: Voice in a browser on this machine (recommended)',
      'Voice · Speech to text: Handled by browser voice (recommended)',
      'Voice · Text to speech: Handled by browser voice (recommended)',
    ]);
  });

  it('the local voice server defaults to the pinned download where a release is pinned', () => {
    expect(hasPinnedServer('linux', 'x64')).toBe(true);
    expect(hasPinnedServer('linux', 'arm64')).toBe(true);
    expect(hasPinnedServer('darwin', 'arm64')).toBe(false);
    expect(hasPinnedServer('win32', 'x64')).toBe(true);
    expect(hasPinnedServer('win32', 'arm64')).toBe(false);
    expect(Object.keys(LIVEKIT_SERVER_PINS.assets).every((key) => !key.startsWith('darwin-'))).toBe(true);
    expect(ADAPTER_FIELD_DEFAULTS['voice_runtime.livekit']?.fetch_server).toBe(hasPinnedServer());

    const registry = createAdapterMechanism({ env: {} }).registry;
    const field = buildWizardPlan(registry, presetOf(BROWSER_VOICE), BROWSER_VOICE)
      .steps.flatMap((step) => step.fields)
      .find((candidate) => candidate.name === 'voice_runtime.livekit.fetch_server');
    expect(field?.default).toBe(hasPinnedServer());
  });
});
