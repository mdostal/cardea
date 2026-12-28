import {
  type AdapterDescriptor,
  createRegistry,
  type DoctorContext,
  ENGINE_CAPABILITY_IDS,
} from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicLlm, googleLlm, openaiCompatibleLlm, openaiLlm } from '../../../src/adapters/index.js';
import { LLM_KEY_SECRET } from '../../../src/adapters/llm/descriptor-common.js';
import { MODEL_SUGGESTIONS } from '../../../src/adapters/llm/models.js';

const DESCRIPTORS: readonly AdapterDescriptor<'llm'>[] = [openaiLlm, anthropicLlm, googleLlm, openaiCompatibleLlm];

function doctorContext(keys: readonly string[]): DoctorContext {
  return Object.freeze({
    scopeId: 'r1',
    displayName: 'Front desk',
    dir: 'scopes/r1/adapters/llm',
    hasSecret: async (name: string) => keys.includes(name),
    env: () => undefined,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('llm descriptors', () => {
  it('descriptors are complete and offline', async () => {
    // The engine registry accepts all four: strict settings schemas, wizard steps, doctor and create.
    const registry = createRegistry({ capabilities: ENGINE_CAPABILITY_IDS, adapters: DESCRIPTORS });
    expect(registry.byCapability('llm').map((descriptor) => descriptor.id)).toEqual([
      'llm.openai',
      'llm.anthropic',
      'llm.google',
      'llm.openai-compatible',
    ]);

    const fetchStub = vi.fn(() => {
      throw new Error('the doctor must not reach the network');
    });
    vi.stubGlobal('fetch', fetchStub);

    for (const descriptor of DESCRIPTORS) {
      const provider = descriptor.id.slice('llm.'.length) as keyof typeof MODEL_SUGGESTIONS;
      const compatible = descriptor.id === 'llm.openai-compatible';

      // A strict settings schema: an unknown key is rejected.
      const model = MODEL_SUGGESTIONS[provider].default;
      const valid = compatible ? { model, baseUrl: 'http://127.0.0.1:11434/v1' } : { model };
      expect(descriptor.settingsSchema.safeParse(valid).success).toBe(true);
      expect(descriptor.settingsSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
      expect(descriptor.settingsSchema.safeParse({ ...valid, apiKey: 'cardea-sentinel-in-settings' }).success).toBe(
        false,
      );

      // It declares its secret, required except on the compatible endpoint.
      expect(descriptor.secrets).toEqual([expect.objectContaining({ name: LLM_KEY_SECRET, required: !compatible })]);

      // A secret-typed key step and a model choice step offering the suggested models with the default first.
      const fields = descriptor.wizardSteps.flatMap((step) => step.fields);
      expect(fields).toContainEqual(expect.objectContaining({ name: LLM_KEY_SECRET, kind: 'secret' }));
      const modelField = fields.find((field) => field.name === 'model');
      expect(modelField?.kind).toBe('choice');
      expect(modelField?.choices?.[0]).toBe(model);
      expect(modelField?.choices).toContain('other');
      const keyStep = descriptor.wizardSteps.find((step) => step.fields.some((field) => field.kind === 'secret'));
      if (!compatible) expect(keyStep?.help).toMatch(/^Create a key at https:\/\//);

      // Doctor, key present: ok. Key missing: a failure naming the fix, or a note for the optional key.
      expect(await descriptor.doctor(doctorContext([LLM_KEY_SECRET]))).toEqual([
        expect.objectContaining({ level: 'ok' }),
      ]);
      const missing = await descriptor.doctor(doctorContext([]));
      if (compatible) {
        expect(missing).toEqual([expect.objectContaining({ level: 'note' })]);
      } else {
        expect(missing).toEqual([
          expect.objectContaining({
            level: 'fail',
            fix: expect.stringMatching(/^Run `cardea settings wizard \S+ llm` and enter an? .+ API key/),
          }),
        ]);
      }
    }
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('the model step offers "other", which opens a free-text model name', () => {
    const other = openaiLlm.wizardSteps.find((step) => step.id === 'model_other');
    expect(other?.when?.({ model: 'other' })).toBe(true);
    expect(other?.when?.({ model: 'gpt-5.4-mini' })).toBe(false);
    expect(other?.check?.({ model: 'other', model_other: ' ' })).toBe('Type a model name.');
    expect(other?.check?.({ model: 'other', model_other: 'gpt-custom' })).toBeUndefined();
  });
});
