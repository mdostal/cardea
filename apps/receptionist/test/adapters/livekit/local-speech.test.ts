// PANT-3460: a speech server of your own. Its address follows the local model's rules (2), setup offers it
// with a local model and says where the audio goes (3), an unreachable server is said and never replaced by
// OpenAI (4), the review names what receives the audio (5), and only a page that asks for a key shows how to
// get one (6). OpenAI settings written before it still load and work.
import { createRegistry } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { FIELD_OPTION_LABELS } from '../../../src/adapters/labels.js';
import { baseUrlProblem, openaiCompatibleSettingsSchema } from '../../../src/adapters/llm/openai-compatible.js';
import {
  LiveKitSettingsSchema,
  livekitRuntimeDescriptor,
  SERVER_BINARY_STEP,
  SPEECH_KEY_SECRET,
  SPEECH_KEY_STEP,
  SPEECH_SERVER_KEY_SECRET,
  SPEECH_SERVER_STEP,
  SPEECH_VOICE_STEP,
  speechFindings,
  speechKeyOf,
} from '../../../src/adapters/voice-runtime/livekit/descriptor.js';
import { speechEnv } from '../../../src/adapters/voice-runtime/livekit/local.js';
import {
  AUDIO_STAYS,
  AUDIO_TO_OPENAI,
  unreachableSpeech,
} from '../../../src/adapters/voice-runtime/livekit/speech-server.js';
import { CAPABILITY_IDS } from '../../../src/capabilities.js';
import { openStoredVoice, voiceMissing } from '../../../src/core/stored-voice.js';
import { deferredGuide } from '../../../src/operations/ops/wizard.js';
import { suggestedSpeech } from '../../../src/wizard/adapter-defaults.js';
import { collectAnswers } from '../../../src/wizard/setup.js';
import { AUDIO_SECTION_TITLE, audioLines, NOTHING_LEAVES } from '../../../src/wizard/steps/core.js';
import { secretsEnv, setupHome } from '../../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../../wizard/support.js';

const SERVER = 'http://127.0.0.1:8000/v1';
const LOCAL = {
  stt: { provider: 'openai-compatible', model: 'Systran/faster-whisper-small' },
  tts: { provider: 'openai-compatible', model: 'speaches-ai/Kokoro-82M-v1.0-ONNX', voice: 'af_heart' },
  speechServer: { baseUrl: SERVER },
};
const OLD_OPENAI = {
  stt: { provider: 'openai', model: 'gpt-4o-mini-transcribe' },
  tts: { provider: 'openai', model: 'gpt-4o-mini-tts', voice: 'alloy' },
  endpointingDelayMs: 500,
  serverBinary: null,
};
const refused: typeof globalThis.fetch = async () => {
  throw new TypeError('fetch failed: connect ECONNREFUSED');
};
const answering: typeof globalThis.fetch = async () => new Response('{"data":[]}', { status: 200 });

describe('point 2: the address follows the local model rules', () => {
  const issue = (
    schema: { safeParse(v: unknown): { success: boolean; error?: { issues: { message: string }[] } } },
    v: unknown,
  ) => schema.safeParse(v).error?.issues.map((i) => i.message);

  it.each(['http://192.0.2.10/v1', 'ftp://localhost/v1', 'not a url', 'https://user:pw@speech.example/v1'])(
    'refuses %s in the same words as llm.openai-compatible',
    (baseUrl) => {
      const llm = issue(openaiCompatibleSettingsSchema, { model: 'm', baseUrl });
      const speech = issue(LiveKitSettingsSchema, { ...LOCAL, speechServer: { baseUrl } });
      expect(llm).toHaveLength(1);
      expect(speech).toEqual(llm);
      expect(SPEECH_SERVER_STEP.check?.(answersFor(baseUrl))).toBe(baseUrlProblem(baseUrl));
    },
  );

  it.each([
    'http://localhost:8000/v1',
    'http://127.0.0.1:8000/v1',
    'http://[::1]:8000/v1',
    'https://speech.example/v1',
  ])('takes %s', (baseUrl) => {
    expect(LiveKitSettingsSchema.safeParse({ ...LOCAL, speechServer: { baseUrl } }).success).toBe(true);
    expect(SPEECH_SERVER_STEP.check?.(answersFor(baseUrl))).toBeUndefined();
  });

  it('a speech server of your own needs its address, and both directions use one provider', () => {
    expect(LiveKitSettingsSchema.safeParse({ ...LOCAL, speechServer: undefined }).success).toBe(false);
    expect(LiveKitSettingsSchema.safeParse({ ...LOCAL, tts: { ...LOCAL.tts, provider: 'openai' } }).success).toBe(
      false,
    );
  });
});

function answersFor(baseUrl: string): Record<string, string> {
  return { stt_provider: 'openai-compatible', baseUrl, stt_model: 's', tts_model: 't', tts_voice_name: 'v' };
}

describe('existing openai settings', () => {
  it('load unchanged, use the OpenAI key and send it to the worker as before', () => {
    const parsed = LiveKitSettingsSchema.parse(OLD_OPENAI);
    expect(parsed).toEqual(OLD_OPENAI);
    expect(LiveKitSettingsSchema.parse({})).not.toHaveProperty('speechServer');
    expect(speechKeyOf(OLD_OPENAI)).toEqual({ name: SPEECH_KEY_SECRET, required: true });
    expect(speechEnv(parsed, 'sk-placeholder')).toEqual({ OPENAI_API_KEY: 'sk-placeholder' });
  });

  it('a speech server of your own gets its own optional key, never the OpenAI key', () => {
    const parsed = LiveKitSettingsSchema.parse(LOCAL);
    expect(speechKeyOf(LOCAL)).toEqual({ name: SPEECH_SERVER_KEY_SECRET, required: false });
    expect(speechEnv(parsed, '')).toEqual({ CARDEA_SPEECH_BASE_URL: SERVER, CARDEA_SPEECH_KEY: '' });
  });
});

describe('point 3: setup', () => {
  it('suggests local speech with a local model, and OpenAI otherwise', () => {
    const field = 'stt_provider';
    expect(suggestedSpeech('voice_runtime.livekit', field, { 'adapters.llm': 'llm.openai-compatible' })).toBe(
      'openai-compatible',
    );
    expect(suggestedSpeech('voice_runtime.livekit', field, { 'adapters.llm': 'llm.gemini' })).toBeUndefined();
    expect(suggestedSpeech('voice_runtime.livekit', 'tts_voice', { 'adapters.llm': 'llm.openai-compatible' })).toBe(
      undefined,
    );
  });

  it('each choice says where the audio goes', () => {
    const words = FIELD_OPTION_LABELS['voice_runtime.livekit.stt_provider'];
    expect(words?.openai?.about).toContain(AUDIO_TO_OPENAI);
    expect(words?.['openai-compatible']?.about).toBe(AUDIO_STAYS);
  });

  it('the voice follows the provider, and local speech asks no OpenAI key', () => {
    const local = { stt_provider: 'openai-compatible' };
    const openai = { stt_provider: 'openai' };
    expect(SPEECH_VOICE_STEP.fields[0]?.kind).toBe('choice');
    expect(SPEECH_VOICE_STEP.when?.(openai)).toBe(true);
    expect(SPEECH_VOICE_STEP.when?.(local)).toBe(false);
    expect(SPEECH_SERVER_STEP.fields.find((f) => f.name === 'tts_voice_name')?.kind).toBe('text');
    expect(SPEECH_SERVER_STEP.when?.(local)).toBe(true);
    expect(SPEECH_SERVER_STEP.when?.(openai)).toBe(false);
    expect(SPEECH_KEY_STEP.when?.(local)).toBe(false);
    expect(SPEECH_KEY_STEP.when?.(openai)).toBe(true);
  });

  it('a local model with LiveKit voice sets up local speech without asking for an OpenAI key', async () => {
    const h = setupHome();
    const prompter = scriptedPrompter({
      ...IDENTITY,
      'model.skip': true,
      'phone.skip': true,
      'where.skip': true,
      'integrations.skip': true,
      'character.skip': true,
      'stack.recommended': false,
      'adapters.voice_runtime': 'voice_runtime.livekit',
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': 'http://127.0.0.1:11434/v1',
      // No speech provider answer: the suggestion (local speech) stands.
      'voice_runtime.livekit.baseUrl': ['http://192.0.2.10/v1', SERVER],
      'voice_runtime.livekit.stt_model': LOCAL.stt.model,
      'voice_runtime.livekit.tts_model': LOCAL.tts.model,
      'voice_runtime.livekit.tts_voice_name': LOCAL.tts.voice,
      'voice_runtime.livekit.fetch_server': true,
    });
    const result = await h.run(['setup'], (given) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers: given }),
    );
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(prompter.asked).toContain('voice_runtime.livekit.stt_provider');
    expect(prompter.asked).not.toContain(`voice_runtime.livekit.${SPEECH_KEY_SECRET}`);
    expect(prompter.asked).not.toContain('voice_runtime.livekit.tts_voice');
    expect(prompter.problems.join('\n')).toMatch(/baseUrl must use https, or http only on a loopback host/);
    // The review names what receives the audio, and that nothing leaves.
    expect(prompter.shown).toContain(AUDIO_STAYS);
    expect(prompter.shown).toContain(NOTHING_LEAVES);

    const adapters = (await h.settings('studio')).adapters as Record<string, { settings: unknown } | null>;
    expect(adapters.voice_runtime?.settings).toMatchObject(LOCAL);
    expect(secretsEnv(h.home)).not.toContain('OPENAI_API_KEY');
  });
});

describe('point 4: an unreachable speech server is said, never replaced by OpenAI', () => {
  const registry = createRegistry({ capabilities: CAPABILITY_IDS, adapters: [livekitRuntimeDescriptor()] });
  const asked: string[] = [];
  const deps = (settings: unknown, fetch: typeof globalThis.fetch) =>
    ({
      home: '/nonexistent',
      slug: 'studio',
      registry,
      settings: {},
      fetch,
      runtime: {
        choose: async () => ({ adapterId: 'voice_runtime.livekit', settings }),
        access: {
          receptionist: async () => ({ state: 'ready' }),
          secretsFor: () => ({
            get: async (name: string) => {
              asked.push(name);
              return undefined;
            },
          }),
        },
      },
    }) as unknown as Parameters<typeof openStoredVoice>[0];

  it('doctor fails with the message; a server that answers is ok', async () => {
    const hasSecret = async () => false;
    const down = await speechFindings({ scopeId: 'studio', settings: LOCAL, hasSecret, fetch: refused });
    expect(down.map((f) => f.level)).toEqual(['note', 'fail']);
    expect(down[0]?.message).toContain('your speech server at 127.0.0.1:8000');
    expect(down[1]?.message).toContain(unreachableSpeech(SERVER));
    expect(unreachableSpeech(SERVER)).toBe(
      'The speech server at 127.0.0.1:8000 cannot be reached, so the voice is off. Start it, or choose another speech provider in the setup wizard. Cardea does not send the audio anywhere else.',
    );
    const up = await speechFindings({ scopeId: 'studio', settings: LOCAL, hasSecret, fetch: answering });
    expect(up.map((f) => f.level)).toEqual(['note', 'ok']);
    const openai = await speechFindings({ scopeId: 'studio', settings: OLD_OPENAI, hasSecret });
    expect(openai[0]?.message).toContain(AUDIO_TO_OPENAI);
    expect(openai[1]?.level).toBe('fail');
  });

  it('the Talk page hears speech_server, and start throws the message without reading the OpenAI key', async () => {
    asked.length = 0;
    expect(await voiceMissing(deps(LOCAL, refused))).toBe('speech_server');
    expect(await voiceMissing(deps(LOCAL, answering))).toBe('not_running');
    await expect(openStoredVoice(deps(LOCAL, refused))).rejects.toThrow(unreachableSpeech(SERVER));
    expect(asked).not.toContain(SPEECH_KEY_SECRET);
  });
});

describe('point 5: the review names what receives the audio', () => {
  const allLocal = {
    'voice_runtime.livekit.stt_provider': 'openai-compatible',
    'adapters.llm': 'llm.openai-compatible',
    'adapters.voice_runtime': 'voice_runtime.livekit',
    'adapters.memory': 'memory.builtin',
    'adapters.calendar': 'none',
    'storage.adapter': 'storage.local',
  };

  it('says nothing leaves only when every chosen part keeps it home', () => {
    expect(AUDIO_SECTION_TITLE).toBe('Where the audio goes');
    expect(audioLines(allLocal)).toEqual([AUDIO_STAYS, NOTHING_LEAVES]);
    // A server at a public address may be a company's: it is named and nothing is promised.
    const speech = 'voice_runtime.livekit.baseUrl';
    expect(audioLines({ ...allLocal, [speech]: 'https://127.0.0.2/v1' })).toEqual([AUDIO_STAYS, NOTHING_LEAVES]);
    expect(audioLines({ ...allLocal, [speech]: 'https://speech.example.com/v1' })).toEqual([
      'The audio goes to your speech server at speech.example.com.',
    ]);
    expect(audioLines({ ...allLocal, 'llm.openai-compatible.baseUrl': 'https://model.example.com/v1' })).toEqual([
      AUDIO_STAYS,
    ]);
    expect(audioLines({ ...allLocal, 'adapters.calendar': 'calendar.calcom' })).toEqual([AUDIO_STAYS]);
    expect(audioLines({ ...allLocal, 'adapters.channel': 'channel.phone-plivo' })).toEqual([AUDIO_STAYS]);
    expect(audioLines({ ...allLocal, 'reach.phone': true })).toEqual([AUDIO_STAYS]);
    expect(audioLines({ ...allLocal, 'adapters.llm': 'llm.gemini' })).toEqual([AUDIO_STAYS]);
    expect(audioLines({ ...allLocal, 'voice_runtime.livekit.stt_provider': 'openai' })).toEqual([AUDIO_TO_OPENAI]);
    expect(audioLines({ 'adapters.llm': 'llm.openai-compatible' })).toEqual([]);
  });

  it('names the company that speaks the replies, and keeps a speech server at home home (PANT-3533)', () => {
    for (const [tts, company] of [
      ['tts.elevenlabs', 'ElevenLabs'],
      ['tts.deepgram', 'Deepgram'],
      ['tts.cartesia', 'Cartesia'],
    ]) {
      expect(audioLines({ ...allLocal, 'adapters.tts': tts })).toEqual([
        AUDIO_STAYS,
        `${company} receives what the receptionist says, to speak it.`,
      ]);
      expect(audioLines({ 'adapters.tts': tts })).toEqual([
        `${company} receives what the receptionist says, to speak it.`,
      ]);
    }
    const own = { ...allLocal, 'adapters.tts': 'tts.openai-compatible' };
    expect(audioLines({ ...own, 'tts.openai-compatible.baseUrl': 'http://localhost:8000/v1' })).toEqual([
      AUDIO_STAYS,
      NOTHING_LEAVES,
    ]);
    expect(audioLines({ ...own, 'tts.openai-compatible.baseUrl': 'https://voice.example.com/v1' })).toEqual([
      AUDIO_STAYS,
      'What the receptionist says goes to your speech server at voice.example.com.',
    ]);
  });
});

describe('point 6: only a page that asks for a key shows how to get one', () => {
  const registry = createRegistry({ capabilities: CAPABILITY_IDS, adapters: [livekitRuntimeDescriptor()] });
  const held = new Map([[`voice_runtime.livekit.${SPEECH_KEY_SECRET}`, { after_apply: true }]]);

  it('the local voice server page carries no OpenAI key words', () => {
    expect(SERVER_BINARY_STEP.help).not.toMatch(/OpenAI|API key/);
    const shown = { id: 'voice_runtime.livekit.server_binary', fields: SERVER_BINARY_STEP.fields };
    expect(deferredGuide(registry, shown, held)).toBeUndefined();
  });

  it('the guide still reaches a page that asks for a key', () => {
    const shown = { id: 'voice_runtime.livekit.speech_server', fields: SPEECH_SERVER_STEP.fields };
    const guide = deferredGuide(registry, shown, held);
    expect(guide?.length ?? 0).toBeGreaterThan(0);
  });
});
