import { type TtsAdapter, TtsError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import {
  GOOGLE_SPEECH_MODELS,
  GOOGLE_SPEECH_VOICES,
  GoogleSpeechSettingsSchema,
  googleSpeech,
  TTS_GOOGLE_ID,
} from '../../src/adapters/tts/google.js';
import { parseScreeningConfig } from '../../src/screening/config.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';
import { ADAPTER_ANSWERS } from '../../src/wizard/adapter-answers.js';

describe('Google TTS adapter (tts.google) and persona profiles (PANT-2613)', () => {
  it('registers tts.google in ADAPTERS and ADAPTER_ANSWERS with Fern in the voice catalog', () => {
    expect(ADAPTERS.some((a) => a.id === TTS_GOOGLE_ID)).toBe(true);
    expect(ADAPTER_ANSWERS[TTS_GOOGLE_ID]).toBeDefined();
    expect(GOOGLE_SPEECH_VOICES).toContain('Fern');
    expect(GoogleSpeechSettingsSchema.parse({ voice: 'Fern' })).toEqual({
      model: GOOGLE_SPEECH_MODELS[0],
      voice: 'Fern',
    });
  });

  it('rejects unknown Google voices with a clear validation error', () => {
    const res = GoogleSpeechSettingsSchema.safeParse({ voice: 'NonExistentVoice' });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toContain('supported Google voices');
    }
  });

  it('reports missing Google API key clearly in doctor() and speak()', async () => {
    const findings = await googleSpeech.doctor({
      scopeId: 'emily',
      displayName: 'Emily',
      dir: '/tmp',
      env: () => undefined,
      hasSecret: async () => false,
    });
    expect(findings[0]?.level).toBe('fail');
    expect(findings[0]?.message).toContain('no API key is set');

    const adapter = (await googleSpeech.create(
      {
        scopeId: 'emily',
        secrets: {
          get: async () => undefined,
          has: async () => false,
        },
      } as unknown as Parameters<typeof googleSpeech.create>[0],
      { voice: 'Fern' },
    )) as TtsAdapter;
    expect(adapter.formats).toEqual(['wav']);
    await expect(
      adapter.speak({
        text: 'Hello from Emily',
        format: 'wav',
        timeoutMs: 1000,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(TtsError);
  });

  it('parses and renders optional persona (role, tone, bio) in operatorBlockText without breaking defaults', () => {
    const withoutPersona = parseScreeningConfig({ receptionistName: 'Ember' });
    const blockWithout = operatorBlockText(withoutPersona);
    expect(blockWithout).toContain('Receptionist: Ember');
    expect(blockWithout).not.toContain('Role:');

    const withPersona = parseScreeningConfig({
      receptionistName: 'Emily',
      persona: {
        role: 'scheduling and intake triage',
        tone: 'warm, concise, and organised',
        bio: 'Handles scheduling and intake calls for Dostal Technology.',
      },
    });
    const blockWith = operatorBlockText(withPersona);
    expect(blockWith).toContain('Receptionist: Emily');
    expect(blockWith).toContain('Role: scheduling and intake triage');
    expect(blockWith).toContain('Tone: warm, concise, and organised');
    expect(blockWith).toContain('Persona: Handles scheduling and intake calls for Dostal Technology.');
  });
});
