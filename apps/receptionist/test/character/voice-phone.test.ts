// S9.20: Given a character voice Puck on Gemini, When a phone turn is spoken,
// Then the fake speech provider received that model, that voice and the instructions.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createGoogleSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { GoogleSpeechSettingsSchema, TTS_GOOGLE_ID } from '../../src/adapters/tts/google.js';
import {
  applyCharacterVoiceToTtsChoice,
  formatVoiceInstructions,
  VOICE_STYLE_BEGIN,
  VOICE_STYLE_END,
} from '../../src/character/voice.js';

/** Minimal valid PCM WAV buffer (44-byte header + 4 bytes of silence). */
function minimalWavBase64(): string {
  const buf = Buffer.alloc(48);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(40, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24);
  buf.writeUInt32LE(48000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(4, 40);
  return buf.toString('base64');
}

describe('S9.20 character voice on phone and browser TTS', () => {
  it('sends the character model, prebuilt voice and delimited instructions to the speech provider', async () => {
    const resolved = applyCharacterVoiceToTtsChoice(
      { adapterId: TTS_GOOGLE_ID, settings: { model: 'gemini-3.8-flash-tts', voice: 'Kore' }, revision: 1 },
      {
        provider: 'google',
        model: 'gemini-2.5-flash-preview-tts',
        voice: 'Puck',
        instructions: 'Warm, crisp, and slightly upbeat.',
      },
    );

    expect(resolved?.adapterId).toBe(TTS_GOOGLE_ID);
    const parsed = GoogleSpeechSettingsSchema.parse(resolved?.settings);
    expect(parsed.model).toBe('gemini-2.5-flash-preview-tts');
    expect(parsed.voice).toBe('Puck');
    expect(parsed.instructions).toContain(VOICE_STYLE_BEGIN);
    expect(parsed.instructions).toContain('Warm, crisp, and slightly upbeat.');
    expect(parsed.instructions).toContain(VOICE_STYLE_END);

    const captured: { url: string; body: Record<string, unknown> }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      captured.push({ url, body });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/wav', data: minimalWavBase64() } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const tts = createGoogleSpeech({
      id: TTS_GOOGLE_ID,
      model: parsed.model,
      voice: parsed.voice,
      ...(parsed.instructions === undefined ? {} : { instructions: parsed.instructions }),
      formats: ['wav'],
      maxChars: 2000,
      apiKey: Secret.from('fake-google-tts-key-for-test'),
      fetchImpl: fakeFetch,
      retryDelaysMs: [],
    });

    const audio = await tts.speak({
      text: 'Hello, this is Example Desk. How can I help?',
      format: 'wav',
      timeoutMs: 5000,
      signal: new AbortController().signal,
    });

    expect(audio.format).toBe('wav');
    expect(captured).toHaveLength(1);
    const req = captured[0];
    expect(req?.url).toContain('gemini-2.5-flash-preview-tts');
    const serialized = JSON.stringify(req?.body);
    expect(serialized).toContain('Puck');
    expect(serialized).toContain(VOICE_STYLE_BEGIN);
    expect(serialized).toContain('Warm, crisp, and slightly upbeat.');
    expect(serialized).toContain(VOICE_STYLE_END);
    expect(serialized).toContain('Hello, this is Example Desk. How can I help?');
  });

  it('caps and strips control characters from speaking style instructions', () => {
    const longInput = `Calm\x00\x07 ${'a'.repeat(400)}`;
    const formatted = formatVoiceInstructions(longInput);
    expect(formatted).toBeDefined();
    expect(formatted).not.toContain('\x00');
    expect(formatted).not.toContain('\x07');
    const inner = formatted?.split('\n')[1] ?? '';
    expect(inner.length).toBeLessThanOrEqual(300);
  });
});
