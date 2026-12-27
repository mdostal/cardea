// The xAI live voice as a choice (PANT-3626): its settings, what the wizard makes of its answers, its price,
// and that it is refused until a safety run of its model passed.
import { describe, expect, it } from 'vitest';
import { liveRuntimeKind } from '../../../src/adapters/voice-runtime/live-runtimes.js';
import {
  XAI_LIVE_MODELS,
  XAI_LIVE_PRIVACY_SENTENCE,
  XAI_LIVE_REUSE_FIELD,
  XAI_LIVE_RUNTIME_ID,
  XaiLiveSettingsSchema,
  xaiLiveDescriptor,
} from '../../../src/adapters/voice-runtime/xai-live/descriptor.js';
import {
  type ModelRun,
  unsafeRuntimeReason,
  XAI_LIVE_LLM,
  XAI_LIVE_RUN_COMMAND,
} from '../../../src/safety/model-runs.js';
import { ADAPTER_ANSWERS } from '../../../src/wizard/adapter-answers.js';

describe('choosing the xAI live voice (PANT-3626)', () => {
  it('defaults to Ara, one model version and the strict check, and refuses "latest"', () => {
    expect(XaiLiveSettingsSchema.parse({})).toEqual({ model: XAI_LIVE_MODELS[0], voice: 'Ara', gate: 'strict' });
    expect(XaiLiveSettingsSchema.safeParse({ model: 'grok-voice-latest' }).success).toBe(false);
    expect(XaiLiveSettingsSchema.safeParse({ voice: 'Nobody' }).success).toBe(false);
    expect(XaiLiveSettingsSchema.safeParse({ gate: 'text_out' }).success).toBe(false);
  });

  it('says who hears the callers and what it costs before it is chosen', () => {
    const help = xaiLiveDescriptor.wizardSteps?.[0]?.help ?? '';
    expect(help).toContain(XAI_LIVE_PRIVACY_SENTENCE);
    expect(help).toContain('$0.08 a minute');
  });

  it('copies the xAI voice’s key on a yes, and never stores the answer', () => {
    const answers = ADAPTER_ANSWERS[XAI_LIVE_RUNTIME_ID]?.({ voice: 'Ara', model: '', [XAI_LIVE_REUSE_FIELD]: true });
    expect(answers).toEqual({
      ok: true,
      settings: { voice: 'Ara' },
      copies: [{ name: 'API_KEY', from: 'tts.xai.API_KEY' }],
    });
  });

  it('is refused with no run on record or a failed one, and offered after a pass', () => {
    const model = XAI_LIVE_MODELS[0];
    const run = (overBudget: boolean) =>
      ({ runtime: XAI_LIVE_RUNTIME_ID, llm: XAI_LIVE_LLM, model, date: '2026-12-26', overBudget }) as ModelRun;
    expect(unsafeRuntimeReason(XAI_LIVE_RUNTIME_ID, model, [])).toContain(XAI_LIVE_RUN_COMMAND);
    expect(unsafeRuntimeReason(XAI_LIVE_RUNTIME_ID, model, [run(true)])).toContain(
      'failed the conversation safety run',
    );
    expect(unsafeRuntimeReason(XAI_LIVE_RUNTIME_ID, model, [run(false)])).toBeUndefined();
  });

  it('is one of the live runtimes the phone and meetings know, with its own voice', async () => {
    const kind = liveRuntimeKind(XAI_LIVE_RUNTIME_ID);
    expect(kind?.voiceFor({}, { provider: 'google', voice: 'Kore' })).toBe('Ara');
    const probe = await kind?.probe({ voice: 'Eve' }, 'fake-key-not-real');
    expect(probe?.voice).toBe('Eve');
    expect(probe?.wire.url).toContain('api.x.ai');
    expect(liveRuntimeKind('voice_runtime.livekit')).toBeUndefined();
  });
});
