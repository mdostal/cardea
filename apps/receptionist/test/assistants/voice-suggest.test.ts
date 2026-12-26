import { describe, expect, it } from 'vitest';
import { GOOGLE_SPEECH_VOICE_STYLES } from '../../src/adapters/tts/google.js';
import { suggestVoices, voiceProviderFor } from '../../src/assistants/voice-suggest.js';

describe('suggestVoices (PANT-3518)', () => {
  it('gives four assistants four different voices', () => {
    for (const provider of ['google', 'openai'] as const) {
      const voices = suggestVoices(provider, [{ manner: 'warm' }, { manner: 'warm' }, {}, { manner: 'formal' }]);
      expect(new Set(voices.map((one) => one.voice)).size).toBe(4);
      expect(voices.every((one) => one.provider === provider)).toBe(true);
    }
  });

  it('picks a Google voice whose speaking style suits the manner', () => {
    const style = (manner: string) =>
      GOOGLE_SPEECH_VOICE_STYLES[suggestVoices('google', [{ manner }])[0]?.voice as 'Kore'];
    expect(style('warm and friendly')).toBe('Warm');
    expect(style('calm, patient')).toBe('Gentle');
    expect(style('upbeat')).toBe('Upbeat');
    expect(style('formal and brisk')).toBe('Firm');
    expect(style('relaxed')).toBe('Casual');
  });

  it('leaves out voices other assistants already have, and is the same every time', () => {
    const first = suggestVoices('openai', [{}], ['alloy', 'ASH']);
    expect(first).toEqual([{ provider: 'openai', voice: 'coral' }]);
    expect(suggestVoices('openai', [{}], ['alloy', 'ash'])).toEqual(first);
  });

  it('uses a voice again only when every one is taken', () => {
    const voices = suggestVoices(
      'openai',
      Array.from({ length: 10 }, () => ({})),
    );
    expect(new Set(voices.slice(0, 9).map((one) => one.voice)).size).toBe(9);
    expect(voices[9]?.voice).toBe('alloy');
  });

  it('matches the speech provider to the install model', () => {
    expect(voiceProviderFor('llm.google')).toBe('google');
    expect(voiceProviderFor('llm.openai')).toBe('openai');
    expect(voiceProviderFor('llm.anthropic')).toBe('openai');
  });
});
