// The key of the receptionist's model stands in for a speech adapter of the same provider (PANT-3560).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeSecretKey, type SecretKey, secretKey } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { googleSpeech } from '../../src/adapters/tts/google.js';
import { openaiSpeech } from '../../src/adapters/tts/openai.js';
import { openHomeAccess } from '../../src/core/adapters.js';
import { inspectAdapter } from '../../src/core/doctor.js';
import { adapterSecrets } from '../../src/core/model-key.js';
import { settingsHome } from '../settings/helpers.js';

function memoryBackend(stored: Record<string, string>) {
  const values = new Map(Object.entries(stored));
  return {
    values,
    read: async (key: SecretKey) => values.get(encodeSecretKey(key)),
    write: async (key: SecretKey, value: string) => void values.set(encodeSecretKey(key), value),
    remove: async (key: SecretKey) => void values.delete(encodeSecretKey(key)),
  };
}
const at = (scope: string, adapter: string) => encodeSecretKey(secretKey(scope, adapter, 'API_KEY'));
const keyOf = async (
  adapter: typeof googleSpeech | typeof openaiSpeech,
  stored: Record<string, string>,
  scopeId = 'studio',
) =>
  (
    await adapterSecrets({
      scopeId,
      adapterId: adapter.id,
      specs: adapter.secrets,
      backend: memoryBackend(stored),
    }).get('API_KEY')
  )?.reveal();

describe('the key of the model stands in for speech of the same provider', () => {
  it('uses it when speech has none, its own or the default of the install', async () => {
    expect(await keyOf(googleSpeech, { [at('studio', 'llm.google')]: 'model-own' })).toBe('model-own');
    expect(await keyOf(googleSpeech, { [at('_install', 'llm.google')]: 'model-install' })).toBe('model-install');
    expect(await keyOf(openaiSpeech, { [at('studio', 'llm.openai')]: 'model-own' })).toBe('model-own');
  });

  it('prefers a key given for speech', async () => {
    const both = { [at('studio', 'llm.google')]: 'model', [at('studio', 'tts.google')]: 'speech' };
    expect(await keyOf(googleSpeech, both)).toBe('speech');
    expect(
      await keyOf(googleSpeech, { [at('studio', 'llm.google')]: 'model', [at('_install', 'tts.google')]: 'speech' }),
    ).toBe('speech');
  });

  it('never uses the key of another provider or another receptionist', async () => {
    expect(await keyOf(googleSpeech, { [at('studio', 'llm.openai')]: 'other' })).toBeUndefined();
    expect(await keyOf(openaiSpeech, { [at('studio', 'llm.google')]: 'other' })).toBeUndefined();
    expect(await keyOf(googleSpeech, { [at('atelier', 'llm.google')]: 'other' })).toBeUndefined();
  });

  it('writes and deletes only the key of speech', async () => {
    const backend = memoryBackend({ [at('studio', 'llm.google')]: 'model' });
    const secrets = adapterSecrets({
      scopeId: 'studio',
      adapterId: googleSpeech.id,
      specs: googleSpeech.secrets,
      backend,
    });
    await secrets.delete('API_KEY');
    expect(backend.values.get(at('studio', 'llm.google'))).toBe('model');
    await expect(secrets.get('OTHER')).rejects.toThrow('not declared');
  });
});

it('doctor reports the voice as ready, and says whose key it uses', async () => {
  const inspect = (stored: Record<string, string>) =>
    inspectAdapter({
      receptionist: 'studio',
      displayName: 'Example Studio',
      adapter: googleSpeech,
      dir: mkdtempSync(join(tmpdir(), 'cardea-model-key-')),
      backend: memoryBackend(stored),
      env: () => undefined,
    } as never);
  const ready = (await inspect({ [at('studio', 'llm.google')]: 'not-a-real-key' })).findings;
  expect(ready.map(({ level }) => level)).toEqual(['ok', 'note']);
  expect(ready[1]?.message).toContain('is the one of llm.google');
  expect(JSON.stringify(ready)).not.toContain('not-a-real-key');
  expect((await inspect({})).findings.some(({ level }) => level === 'fail')).toBe(true);
});

it('the scope a phone call makes its voice with holds the key of the model', async () => {
  const { home } = await settingsHome();
  await createLocalSecretBackend({ home, env: {} }).write(
    secretKey('studio', 'llm.google', 'API_KEY'),
    'not-a-real-key',
  );
  const access = openHomeAccess({ home, env: {} });
  try {
    const scope = await access.scopeFor('studio', googleSpeech);
    expect((await scope.secrets.get('API_KEY'))?.reveal()).toBe('not-a-real-key');
  } finally {
    await access.close();
  }
});
