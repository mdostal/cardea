// S9.22: Given no character voice, When a turn is spoken, Then the configured voice is used as before.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { startCommand } from '../../src/adapters/channel/meet-browser/settings.js';
import { createGoogleSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { GoogleSpeechSettingsSchema, TTS_GOOGLE_ID } from '../../src/adapters/tts/google.js';
import { applyCharacterVoiceToTtsChoice, meetingBotVoiceOf, VOICE_STYLE_BEGIN } from '../../src/character/voice.js';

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

describe('S9.22 no character voice leaves configured voice and bot command unchanged', () => {
  it('uses the configured voice unchanged when the character has no voice', async () => {
    const configured = {
      adapterId: TTS_GOOGLE_ID,
      settings: { model: 'gemini-3.8-flash-tts', voice: 'Kore' },
      revision: 3,
    };

    const resolved = applyCharacterVoiceToTtsChoice(configured, undefined);
    expect(resolved).toBe(configured);

    const parsed = GoogleSpeechSettingsSchema.parse(resolved?.settings);
    expect(parsed).toEqual({ model: 'gemini-3.8-flash-tts', voice: 'Kore' });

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
      formats: ['wav'],
      maxChars: 2000,
      apiKey: Secret.from('fake-google-tts-key-for-test'),
      fetchImpl: fakeFetch,
      retryDelaysMs: [],
    });

    await tts.speak({
      text: 'Hello, this is Example Desk.',
      format: 'wav',
      timeoutMs: 5000,
      signal: new AbortController().signal,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toContain('gemini-3.8-flash-tts');
    const serialized = JSON.stringify(captured[0]?.body);
    expect(serialized).toContain('Kore');
    expect(serialized).not.toContain(VOICE_STYLE_BEGIN);
  });

  it('leaves the meeting bot command unchanged when no character voice is set', () => {
    expect(meetingBotVoiceOf(null)).toBeUndefined();
    const cmd = startCommand('http://127.0.0.1:8765');
    expect(cmd).not.toContain('--tts');
    expect(cmd).not.toContain('--env-file');
  });
});
