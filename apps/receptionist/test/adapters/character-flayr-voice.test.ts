import { Secret } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { FLAYR_CLONE_NOTE } from '../../src/adapters/character/flayr.js';
import { adapterSpeech } from '../../src/adapters/channel/phone-plivo/voice.js';
import { createGoogleSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { GOOGLE_SPEECH_MAX_CHARS, GoogleSpeechSettingsSchema, TTS_GOOGLE_ID } from '../../src/adapters/tts/google.js';
import { withCharacterVoice } from '../../src/character/voice.js';
import { dragonBible } from '../fixtures/dragon-bible.js';
import { GOOGLE_SHAPE, linePitch, toneWav } from '../support/fake-tts.js';
import { fakeFlayr, install } from './flayr-fake.js';

it('imports the dragon and speaks with Google Puck on a scripted phone turn', async () => {
  Object.assign(fakeFlayr().bible, dragonBible);
  const { h, read } = await install();
  expect(read()?.manifest.voice).toEqual({
    provider: 'google',
    model: 'gemini-3.8-flash-tts',
    voice: 'Puck',
    instructions: 'Quick and dry.',
  });

  const choose = withCharacterVoice(h.home, async (_scope: string, _capability: string) => ({
    adapterId: 'tts.openai',
    settings: {},
    revision: 1,
  }));
  const choice = await choose('studio', 'tts');
  expect(choice.adapterId).toBe(TTS_GOOGLE_ID);
  const settings = GoogleSpeechSettingsSchema.parse(choice.settings);
  const requests: string[] = [];
  const tts = createGoogleSpeech({
    id: choice.adapterId,
    model: settings.model,
    voice: settings.voice,
    ...(settings.instructions ? { instructions: settings.instructions } : {}),
    formats: ['wav'],
    maxChars: GOOGLE_SPEECH_MAX_CHARS,
    apiKey: Secret.of('fake-speech-key'),
    retryDelaysMs: [],
    async fetchImpl(url, init) {
      requests.push(String(url), String(init?.body));
      const data = Buffer.from(toneWav(GOOGLE_SHAPE, 0.5)).subarray(44).toString('base64');
      return Response.json({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data } }] } }],
      });
    },
  });
  const fallback = vi.fn(async () => Buffer.alloc(0));
  const phone = adapterSpeech(tts, { listen: vi.fn(), speak: fallback });
  const line = await phone.speak('Welcome to the studio.', new AbortController().signal);
  expect(fallback).not.toHaveBeenCalled();
  expect(requests[0]).toContain('/models/gemini-3.8-flash-tts:');
  expect(requests[1]).toContain('"voiceName":"Puck"');
  expect(requests[1]).toContain('Welcome to the studio.');
  expect(line).toHaveLength(4000);
  expect(Math.abs(linePitch(line) - GOOGLE_SHAPE.toneHz)).toBeLessThan(30);
});

it('routes a qualified OpenAI model to its own adapter', async () => {
  fakeFlayr().bible.voice = { gatewayModelId: 'openai/tts-1', gatewayVoice: 'alloy', instructions: 'Warm' };
  const { read } = await install();
  expect(read()?.manifest.voice).toMatchObject({ provider: 'openai', model: 'tts-1', voice: 'alloy' });
});

it.each([
  ['other/tts-1', 'Unknown Flayr voice provider'],
  ['google/tts-1', 'Unsupported Flayr voice model for google'],
  ['openai/tts-1/extra', 'Unsupported Flayr voice model for openai'],
])('warns without guessing a voice for %s on setup and refresh', async (model, warning) => {
  fakeFlayr().bible.voice.gatewayModelId = model;
  const { read, result, preview } = await install();
  expect(result.out).toContain(warning);
  expect(read()?.manifest.voice).toBeUndefined();
  expect(await preview()).toContain(warning);
});

// PANT-2893: a Flayr voice clone speaks only inside Flayr, so the rest imports and the receptionist keeps its voice.
const avatarVoice = {
  source: 'clone',
  voiceCloneId: 'vc_example',
  exaggeration: 0.7,
  cfgWeight: 0.3,
  gatewayModelId: 'google/gemini-3.8-flash-tts',
  gatewayVoice: 'Puck',
  instructions: 'Leftover stock style',
};

it('imports a character with a Flayr voice clone, keeps the own voice and shows the note in the wizard', async () => {
  Object.assign(fakeFlayr().bible, { ...dragonBible, voice: avatarVoice });
  const { h, read, result, preview } = await install();
  expect(result.out).toContain(FLAYR_CLONE_NOTE);
  const installed = read();
  expect(installed?.manifest.name).toBe('Studio Dragon');
  expect(installed?.manifest.voice).toBeUndefined();
  expect(installed?.manifest.persona?.sample_lines).toEqual(['Welcome to the studio.']);

  const own = { adapterId: 'tts.openai', settings: { voice: 'alloy' }, revision: 1 };
  const choose = withCharacterVoice(h.home, async (_scope: string, _capability: string) => own);
  expect(await choose('studio', 'tts')).toEqual(own);
  expect(await preview()).toContain(FLAYR_CLONE_NOTE);
});

it('drops an earlier stock voice when the Flayr character switches to a clone, after review', async () => {
  const { bible } = fakeFlayr();
  const { read, preview, apply } = await install();
  expect(read()?.manifest.voice?.voice).toBe('first');
  Object.assign(bible.voice, avatarVoice);
  const shown = await preview();
  expect(shown).toContain(FLAYR_CLONE_NOTE);
  expect(shown).toMatch(/voice/);
  expect(await apply()).toMatchObject({ changed: ['voice'] });
  expect(read()?.manifest.voice).toBeUndefined();
});
