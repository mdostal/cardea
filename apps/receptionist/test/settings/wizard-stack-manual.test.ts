// S11.26: "choose each piece" asks the pieces by hand through their own adapter steps and checks. The
// operator picks LiveKit Agents as the voice runtime and a local model endpoint; both are set once
// their checks pass, and every other piece keeps the recommended adapter.
import { expect, it } from 'vitest';
import { collectAnswers } from '../../src/wizard/setup.js';
import { secretsEnv, setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

const LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';

it('S11.26 choose each piece: LiveKit voice and a local model are set after their checks, the rest stay recommended', async () => {
  const h = setupHome();
  const prompter = scriptedPrompter({
    ...IDENTITY,
    // The main sections are skipped, so every piece is chosen here.
    'model.skip': true,
    'phone.skip': true,
    'where.skip': true,
    'integrations.skip': true,
    'character.skip': true,
    'stack.recommended': false,
    'adapters.voice_runtime': 'voice_runtime.livekit',
    // A local model suggests local speech (PANT-3460); this test takes OpenAI's instead.
    'voice_runtime.livekit.stt_provider': 'openai',
    // The key check refuses an empty key once, then takes one.
    'voice_runtime.livekit.OPENAI_API_KEY': ['', 'placeholder-speech-key'],
    'voice_runtime.livekit.fetch_server': true,
    'adapters.llm': 'llm.openai-compatible',
    // The endpoint check refuses plain http off this machine once, then takes the local server.
    'llm.openai-compatible.baseUrl': ['http://192.0.2.10/v1', LOCAL_ENDPOINT],
  });
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);

  // Each piece was asked in "How it is built", after the choice itself: the model first (the voice
  // pieces may copy its key), then the others in the order of their groups.
  const pieces = ['adapters.llm', 'adapters.voice_runtime', 'adapters.tts', 'adapters.memory', 'adapters.embeddings'];
  const at = pieces.map((piece) => prompter.asked.indexOf(piece));
  expect(at.every((index) => index > prompter.asked.indexOf('stack.recommended'))).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(prompter.asked).toContain('storage.adapter');
  // Both checks refused first and passed second.
  expect(prompter.problems.join('\n')).toMatch(/Paste a key, or answer yes to copy the model key\./);
  expect(prompter.problems.join('\n')).toMatch(/baseUrl must use https, or http only on a loopback host/);

  for (const line of [
    'How it is built: chosen piece by piece',
    'Voice · Listening and speaking: Voice in a browser on this machine (chosen; recommended: Not needed)',
    'Voice · Text to speech: Not needed (recommended)',
    'Thinking · Conversation model: A model on your own computer (chosen; recommended: Google Gemini)',
    'Remembering · Memory: Built-in memory (recommended)',
    'Remembering · Finding related notes: Not needed (recommended)',
    'Storing · Storage: This machine (recommended)',
  ]) {
    expect(prompter.shown).toContain(line);
  }

  const adapters = (await h.settings('studio')).adapters as Record<
    string,
    { id: string; settings: Record<string, unknown> } | null
  >;
  expect(adapters.voice_runtime).toMatchObject({
    id: 'voice_runtime.livekit',
    settings: { stt: { provider: 'openai' }, tts: { provider: 'openai', voice: 'alloy' }, serverBinary: null },
  });
  expect(adapters.llm).toEqual({
    id: 'llm.openai-compatible',
    settings: { model: 'llama3.2', baseUrl: LOCAL_ENDPOINT },
  });
  expect(adapters.memory?.id).toBe('memory.builtin');
  expect(adapters).toMatchObject({ tts: null, embeddings: null, numbers: null, channel: null, calendar: null });
  // The speech key went to the secrets file under the voice runtime's own name; the local model needs none.
  const secrets = secretsEnv(h.home);
  expect(secrets).toContain('CARDEA_SECRET__STUDIO__VOICE_URUNTIME_PLIVEKIT__OPENAI_API_KEY=');
  expect(secrets).not.toContain('LLM_POPENAI_HCOMPATIBLE');
});
