// The speech and listening adapters that may use the key of the receptionist's model of the same provider
// (PANT-3560). One key opens the whole of Google or OpenAI, so a person who gave it for the model is not asked for
// it again, on any path: a phone call, a meeting, the browser, a voice sample. The adapter's own key always wins,
// the key of another provider is never used, and nothing is copied: change the model's key and the voice follows.
import { createScopedSecrets, type ScopedSecrets, type ScopedSecretsOptions } from '@cardea/conversation';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { googleStt } from '../adapters/stt/google.js';
import { TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import { TTS_OPENAI_ID } from '../adapters/tts/openai.js';

const MODEL_OF: ReadonlyMap<string, string> = new Map([
  [TTS_GOOGLE_ID, 'llm.google'],
  [googleStt.id, 'llm.google'],
  [TTS_OPENAI_ID, 'llm.openai'],
]);

/** The model adapter whose key a speech adapter may use when it has none of its own, if there is one. */
export function modelKeyAdapterOf(adapterId: string): string | undefined {
  return MODEL_OF.get(adapterId);
}

export interface AdapterSecretsOptions extends ScopedSecretsOptions {
  /** Called with the secret's name and the model adapter each time the model's key stands in. */
  onModelKeyUse?(name: string, modelAdapterId: string): void;
}

/** `createScopedSecrets`, with the model's key of the same provider standing in for a missing API key. */
export function adapterSecrets({ onModelKeyUse, ...opts }: AdapterSecretsOptions): ScopedSecrets {
  const own = createScopedSecrets(opts);
  const modelId = modelKeyAdapterOf(opts.adapterId);
  if (modelId === undefined || !opts.specs.some(({ name }) => name === LLM_KEY_SECRET)) return own;
  const model = createScopedSecrets({
    scopeId: opts.scopeId,
    adapterId: modelId,
    specs: [{ name: LLM_KEY_SECRET, purpose: 'the key of the model of the same provider', required: false }],
    backend: opts.backend,
  });
  return Object.freeze({
    async get(name: string) {
      const value = await own.get(name);
      if (value !== undefined || name !== LLM_KEY_SECRET) return value;
      const borrowed = await model.get(name);
      if (borrowed !== undefined) onModelKeyUse?.(name, modelId);
      return borrowed;
    },
    set: own.set,
    delete: own.delete,
  });
}
