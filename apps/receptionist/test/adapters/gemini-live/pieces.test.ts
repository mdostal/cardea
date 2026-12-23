// PANT-2921: the Gemini Live runtime's pieces on their own: voices and settings (AC5), the audio
// codec, the speech gate, the wire over a real socket to the fake server on 127.0.0.1, and the
// restart after a second refusal (grill L2). Nothing here calls Google.
import { describe, expect, it } from 'vitest';
import {
  GEMINI_LIVE_WIZARD_STEPS,
  GeminiLiveSettingsSchema,
  geminiLiveDescriptor,
  LIVE_PREVIEW_SENTENCE,
  LIVE_PRIVACY_SENTENCE,
} from '../../../src/adapters/voice-runtime/gemini-live/descriptor.js';
import { coveredBytes, ResponseGate, wholeWordsOf } from '../../../src/adapters/voice-runtime/gemini-live/gate.js';
import { GEMINI_LIVE_CAPABILITIES, wsConnect } from '../../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { RESTART_NOTICE } from '../../../src/adapters/voice-runtime/gemini-live/session.js';
import { ttsLineSpeaker } from '../../../src/adapters/voice-runtime/gemini-live/tts-lines.js';
import { chooseLiveVoice, DEFAULT_LIVE_VOICE } from '../../../src/adapters/voice-runtime/gemini-live/voices.js';
import { createLiveWire, type LiveEvent } from '../../../src/adapters/voice-runtime/gemini-live/wire.js';
import {
  linearToMulaw,
  MULAW_BYTES_PER_MS,
  mulaw8kToPcm16k,
  mulawToLinear,
  pcm24kToMulaw8k,
  pcmToMulaw8k,
  wavPcm,
} from '../../../src/adapters/voice-runtime/phone-audio.js';
import { createVoiceBook, FAKE_MS_PER_CHAR, listenFakeLive } from '../../support/fake-live.js';
import { LIVE_LINES, LIVE_RULES, LIVE_SESSION, liveRig, RULES_RUN } from '../../support/gemini-live-rig.js';

describe('AC5: a Live voice outside the list is refused, naming the setting', () => {
  it('in the runtime settings', () => {
    const parsed = GeminiLiveSettingsSchema.safeParse({ voice: 'Nova' });
    expect(parsed.success).toBe(false);
    const message = parsed.error?.issues.map((issue) => issue.message).join(' ') ?? '';
    expect(message).toContain('voice_runtime.gemini_live setting voice');
    expect(message).toContain('"Nova" is not a Gemini Live voice');
    expect(message).toContain('Puck');
  });

  it('when the runtime is created from bad settings', async () => {
    await expect(geminiLiveDescriptor.create({} as never, { voice: 'Nova' })).rejects.toThrow(
      /voice_runtime\.gemini_live setting voice: "Nova" is not a Gemini Live voice/,
    );
  });

  it('on a character', () => {
    expect(() => chooseLiveVoice(undefined, { provider: 'google', voice: 'Nova' })).toThrow(
      /the character's voice \(voice\.voice\): "Nova" is not a Gemini Live voice/,
    );
  });

  it('a listed voice is taken in its own spelling, the setting before the character', () => {
    expect(GeminiLiveSettingsSchema.parse({ voice: 'puck' }).voice).toBe('Puck');
    expect(GeminiLiveSettingsSchema.parse({})).toEqual({ model: 'gemini-3.1-flash-live-preview', gate: 'strict' });
    expect(chooseLiveVoice('Kore', { provider: 'google', voice: 'Charon' })).toBe('Kore');
    expect(chooseLiveVoice(undefined, { provider: 'google', voice: 'charon' })).toBe('Charon');
    expect(chooseLiveVoice(undefined, { provider: 'elevenlabs', voice: 'Rachel' })).toBe(DEFAULT_LIVE_VOICE);
    expect(chooseLiveVoice(undefined, undefined)).toBe('Puck');
  });

  it('the wizard step says Google hears the callers and the models are previews', () => {
    const help = GEMINI_LIVE_WIZARD_STEPS[0]?.help ?? '';
    expect(help).toContain(LIVE_PRIVACY_SENTENCE);
    expect(help).toContain(LIVE_PREVIEW_SENTENCE);
    expect(GEMINI_LIVE_CAPABILITIES.speechToSpeech).toBe(true);
  });
});

describe('audio', () => {
  it('mu-law round-trips its own codes and the phone rates convert', () => {
    for (const code of [0x01, 0x20, 0x7e, 0x81, 0xa0, 0xfe]) expect(linearToMulaw(mulawToLinear(code))).toBe(code);
    const phone = Buffer.alloc(160, linearToMulaw(4000));
    const pcm16 = mulaw8kToPcm16k(phone);
    expect(pcm16.length).toBe(160 * 2 * 2);
    const pcm24 = Buffer.alloc(480 * 2);
    for (let i = 0; i < 480; i++) pcm24.writeInt16LE(4000, i * 2);
    const back = pcm24kToMulaw8k(pcm24);
    expect(back.length).toBe(160);
    expect(back.every((byte) => byte === linearToMulaw(4000))).toBe(true);
    expect(pcmToMulaw8k(pcm24, 24000)).toEqual(back);
    expect(MULAW_BYTES_PER_MS).toBe(8);
  });

  it('reads a WAV file and speaks a line through a TTS adapter as phone audio', async () => {
    const book = createVoiceBook();
    const read = wavPcm(book.wav('Hello there.'));
    expect(read?.rate).toBe(24000);
    expect(read?.pcm).toEqual(book.pcm24k('Hello there.'));
    expect(wavPcm(Buffer.from('not a wav file at all, just some words'))).toBeUndefined();
    const asked: unknown[] = [];
    const speak = ttsLineSpeaker({
      maxChars: 500,
      speak: async (request: { text: string }) => {
        asked.push(request);
        return { audio: book.wav(request.text), format: 'wav' };
      },
    } as never);
    const audio = await speak('Hello there.', new AbortController().signal);
    expect(audio).toEqual(book.mulaw('Hello there.'));
    expect(asked).toHaveLength(1);
  });
});

describe('the speech gate', () => {
  it('strict releases only what the guarded text covers, then all once the reply passed', () => {
    const gate = new ResponseGate('r1', 'strict');
    gate.push(Buffer.alloc(8000, 1));
    expect(gate.take(10_000).length).toBe(0);
    gate.guard(10);
    expect(gate.take(10_000).length).toBe(coveredBytes(10));
    expect(coveredBytes(10)).toBe(10 * 50 * 8);
    gate.open();
    gate.complete = true;
    expect(gate.take(10_000).length).toBe(8000 - coveredBytes(10));
    expect(gate.drained()).toBe(true);
  });

  it('cut releases as it comes', () => {
    const gate = new ResponseGate('r1', 'cut');
    gate.push(Buffer.alloc(1000, 1));
    expect(gate.take(600).length).toBe(600);
    expect(gate.take(600).length).toBe(400);
  });

  it('what was heard is whole words of the audio released, never more', () => {
    const gate = new ResponseGate('r1', 'cut');
    gate.text = 'Hello there, how are you today?';
    // Audio for the whole text, at 70 ms a letter.
    gate.push(Buffer.alloc(gate.text.length * FAKE_MS_PER_CHAR * 8, 1));
    gate.take(13 * FAKE_MS_PER_CHAR * 8);
    expect(gate.heard()).toBe('Hello there,');
    expect(wholeWordsOf('Hello there', 3)).toBe('');
    expect(wholeWordsOf('Hello there', 50)).toBe('Hello there');
    expect(new ResponseGate('r2', 'strict').heard()).toBe('');
  });
});

describe('the wire, over a real socket to the fake Live server', () => {
  it('connects with the key in a header, sets up and reads setupComplete', async () => {
    const server = await listenFakeLive();
    try {
      const wire = await createLiveWire({
        apiKey: 'fake-key-not-real',
        model: 'fake-live-model',
        baseURL: server.baseURL,
      });
      expect(wire.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/.*BidiGenerateContent/);
      expect(wire.url).not.toContain('fake-key-not-real');
      const socket = wsConnect(wire.url, wire.headers);
      const parse = wire.parser();
      const events: LiveEvent[] = [];
      const ready = new Promise<void>((resolve) => {
        socket.onMessage((text) => {
          events.push(...parse(text));
          if (events.some((event) => event.type === 'ready')) resolve();
        });
      });
      socket.send(wire.setup({ instructions: LIVE_RULES, voice: 'Puck', functions: [], textOut: false }));
      await ready;
      socket.send(wire.said('Hello, this is the front desk.'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      socket.close();

      expect(server.headers[0]?.['x-goog-api-key']).toBe('fake-key-not-real');
      expect(server.paths[0]).toContain('BidiGenerateContent');
      const setup = server.received[0]?.setup as Record<string, unknown> | undefined;
      expect(setup).toMatchObject({ realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 800 } } });
      expect(JSON.stringify(setup)).toContain('Puck');
      expect(server.received[1]).toEqual({
        clientContent: {
          turns: [{ role: 'model', parts: [{ text: 'Hello, this is the front desk.' }] }],
          turnComplete: false,
        },
      });
    } finally {
      await server.close();
    }
  });

  it('an unreadable server frame gives no events', async () => {
    const wire = await createLiveWire({ apiKey: 'fake-key-not-real', model: 'fake-live-model' });
    const parse = wire.parser();
    expect(parse('not json')).toEqual([]);
    expect(parse('[1,2]')).toEqual([]);
    expect(wire.history([])).toBeUndefined();
  });
});

describe('a second refusal restarts Live once; the next refusal ends the call with a message (grill L2)', () => {
  it('restarts with fresh instructions and the notice, never the transcript, then ends', async () => {
    const rig = await liveRig();
    const done = rig.runtime.session(LIVE_SESSION)?.done;
    const leak = (n: number) => `Reply ${n}: the rule is to ${RULES_RUN} today.`;
    const first = rig.fake.latest();

    first.hear('Hello, who am I speaking with?');
    void first.reply(leak(1), { transcript: 'ahead' });
    await rig.advance(leak(1).length * FAKE_MS_PER_CHAR + 1500);
    expect(rig.fake.sessions).toHaveLength(1);

    first.hear('Hello again?');
    void first.reply(leak(2), { transcript: 'ahead' });
    await rig.advance(leak(2).length * FAKE_MS_PER_CHAR + 1500);
    expect(rig.fake.sessions).toHaveLength(2);
    expect(first.closed).toBe(true);
    const second = rig.fake.latest();
    expect(second.instructions()).toBe(`${LIVE_RULES}\n\n${RESTART_NOTICE}`);
    expect(second.clientTurns()).toEqual([]);
    expect(rig.events.filter((event) => event.type === 'ended')).toEqual([]);

    // A good reply in the new session is heard.
    second.hear('Can I leave a message?');
    void second.reply('Of course, go ahead.');
    await rig.advance(6000);
    expect(rig.phone.spoken().at(-1)).toBe('Of course, go ahead.');

    second.hear('One more thing.');
    void second.reply(leak(3), { transcript: 'ahead' });
    await rig.advance(leak(3).length * FAKE_MS_PER_CHAR + 3000);
    expect(await done).toMatchObject({
      by: 'engine',
      reasonCode: 'refused_after_restart',
      handoff: { kind: 'message' },
    });
    expect(rig.events).toEqual([{ type: 'ended', by: 'engine' }]);
    expect(rig.fake.sessions).toHaveLength(2);
    expect(rig.phone.spoken().filter((line) => line === LIVE_LINES.refusal)).toHaveLength(3);
    for (const n of [1, 2, 3]) expect(rig.phone.heard().some((run) => run.text === leak(n))).toBe(false);
  });
});

describe('text_out on a Live model that answers in audio only (PANT-2922, measured)', () => {
  it('is refused in settings, naming the gate and the model; strict and cut are not', () => {
    const parsed = GeminiLiveSettingsSchema.safeParse({ gate: 'text_out' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['gate']);
    expect(parsed.error?.issues[0]?.message).toContain('gemini-3.1-flash-live-preview answers in audio only');
    expect(GeminiLiveSettingsSchema.parse({ gate: 'cut' }).gate).toBe('cut');
    expect(GeminiLiveSettingsSchema.parse({ gate: 'text_out', model: 'a-text-capable-live-model' }).gate).toBe(
      'text_out',
    );
  });

  it('is refused for gemini-3.8-live and gemini-4-live, which close a text session with 1007 (PANT-3270)', () => {
    for (const model of ['gemini-3.8-live', 'gemini-4-live']) {
      const parsed = GeminiLiveSettingsSchema.safeParse({ gate: 'text_out', model });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toContain(`${model} answers in audio only`);
    }
  });

  it('passes the close code and reason a server gives to the session', async () => {
    const reasons: (string | undefined)[] = [];
    const server = new (await import('ws')).WebSocketServer({ port: 0 });
    server.on('connection', (ws) => ws.close(1007, 'not supported'));
    const port = (server.address() as { port: number }).port;
    const socket = wsConnect(`ws://127.0.0.1:${port}`, {});
    await new Promise<void>((resolve) =>
      socket.onClose((code, reason) => {
        reasons.push(`${code} ${reason}`);
        resolve();
      }),
    );
    server.close();
    expect(reasons).toEqual(['1007 not supported']);
  });
});
