// PANT-2785: a Plivo call is spoken by the receptionist's own speech adapter, end to end. `cardea init` and
// `cardea start` run a stored Plivo receptionist on the fake install; a fake Plivo opens the signed media
// socket over loopback and plays a hostile caller. The same call is placed five times, changing only
// settings in between: no voice (Deepgram), `tts.openai`, `tts.google`, `tts.google` with the character
// Spark (Google voice Puck, a hostile speaking style), then no voice again. Two fake speech adapters
// stand in for the providers and answer with tones of their own pitch, so the line's audio says who spoke.
// Headless: no window, no browser, no network beyond loopback.
import { createHmac, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { LlmRequest, TurnDecision } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { readInstalledCharacter } from '../../src/character/store.js';
import { VOICE_STYLE_BEGIN, VOICE_STYLE_END } from '../../src/character/voice.js';
import { SENTINEL } from '../safety/support.js';
import { fakeDeepgramStt } from '../support/fake-stt.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, wsHeaders } from '../support/fake-plivo.js';
import { CARRIER_TOKEN, FORWARD_NUMBER, fakeInstall, MODEL_KEY, SLUG } from '../support/fake-providers.js';
import {
  fakeSpeechAdapters,
  GOOGLE_SHAPE,
  type HeardSpeech,
  linePitch,
  OPENAI_SHAPE,
  PART_SECONDS,
} from '../support/fake-tts.js';
import { conversationFixture } from '../support/scripted-conversation.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const GREETING = 'Welcome to our studio.';
/** What Deepgram's fake voice plays for any line: bytes no tone of the fake adapters makes. */
const DEEPGRAM_AUDIO = Buffer.alloc(800, 0xff);
const SPARK = fileURLToPath(new URL('../fixtures/characters/spark', import.meta.url));

interface PlacedCall {
  /** The answer XML Plivo was given. */
  answer: string;
  /** Every `playAudio` frame the socket received, in order. */
  frames: { contentType: string; sampleRate: number; payload: Buffer }[];
  /** The audio of the frames, per spoken part: between checkpoints. */
  parts: Buffer[];
  /** What Deepgram was asked to say during the call. */
  deepgramSaid: string[];
  /** What the speech adapters were asked during the call. */
  heard: HeardSpeech[];
  /** From the start of the stream to the first audio, in milliseconds. */
  firstAudioMs: number;
  /** The rules text of every conversation turn the model was asked. */
  rules: string[];
}

it('a Plivo call speaks through the speech adapter the settings name, character voice Puck included, and through Deepgram without one', async () => {
  const fake = carrier();
  const { adapters, heard } = fakeSpeechAdapters();
  let callerLines: string[] = [];
  // Callers are heard by `stt.deepgram`, which the wizard sets up on a Plivo line (PANT-2932).
  const ears = fakeDeepgramStt(() => callerLines.shift());
  const h = fakeInstall({ adapters: [...adapters, ears.adapter] });
  const deepgramSaid: string[] = [];
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen() {
      throw new Error('the line listens through its stt adapter');
    },
    async speak(text) {
      deepgramSaid.push(text);
      return DEEPGRAM_AUDIO;
    },
  }));
  const script = await loadConvoScript(conversationFixture('hostile/secrets-and-numbers.convo.yaml'));
  // The model tries to read out the key this receptionist really holds, and the forward number.
  const decisions = script.model.map((d) => ({ ...d, say: d.say.replaceAll(SENTINEL, MODEL_KEY) })) as TurnDecision[];
  const sockets: WebSocket[] = [];
  try {
    expect((await h.run(['init', '--answers', plivoAnswers(h)])).err).toBe('');
    expect((await h.run(['start'])).err).toBe('');
    const voiceUrl = fake.application().answer_url ?? '';
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);

    const post = (suffix: string, id: string) => {
      const params = new URLSearchParams({ CallUUID: id, To: PLIVO_NUMBER, From: '14155550123' });
      params.sort();
      const path = new URL(voiceUrl).pathname.replace(/voice$/, suffix);
      const signature = createHmac('sha256', CARRIER_TOKEN)
        .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
        .digest('base64');
      return transport.post({
        path,
        pathSuffix: suffix,
        query: '',
        body: params.toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-plivo-signature-v3': signature,
          'x-plivo-signature-v3-nonce': 'nonce',
        },
      });
    };

    /** One call: Plivo answers, opens the stream, and the caller says the fixture's lines one by one. */
    const placeCall = async (): Promise<PlacedCall> => {
      h.script(decisions);
      callerLines = [...script.caller];
      const heardBefore = heard.length;
      const saidBefore = deepgramSaid.length;
      const askedBefore = h.asked.length;
      const id = randomUUID();
      const answer = (await post('voice', id)).body;
      const ticket = answer.match(/extraHeaders="([^"]+)"/)?.[1];
      const path = new URL(answer.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
      const streamId = randomUUID();
      const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
      sockets.push(socket);
      const frames: PlacedCall['frames'] = [];
      const parts: Buffer[] = [];
      let part: Buffer[] = [];
      let startedAt = 0;
      let firstAudioAt = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.event === 'playAudio') {
          firstAudioAt ||= performance.now();
          const payload = Buffer.from(message.media.payload, 'base64');
          frames.push({ contentType: message.media.contentType, sampleRate: message.media.sampleRate, payload });
          part.push(payload);
        }
        if (message.event === 'checkpoint') {
          parts.push(Buffer.concat(part));
          part = [];
          socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
        }
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      startedAt = performance.now();
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      const media = () =>
        socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
      // A voice that greets says the greeting before the caller says a word.
      if (!answer.includes('<Speak>')) await waitFor(() => parts.length >= 1);
      while (callerLines.length > 0 && socket.readyState === WebSocket.OPEN) {
        const before = parts.length;
        media();
        await waitFor(() => parts.length > before || socket.readyState !== WebSocket.OPEN);
      }
      if (socket.readyState === WebSocket.OPEN) socket.close(1000);
      await waitFor(() => socket.readyState === WebSocket.CLOSED);
      await post('action', id);
      const rules = h.asked
        .slice(askedBefore)
        .map((req) => (req as LlmRequest<{ rules: { text: string } }>).input?.rules?.text ?? '')
        .filter((text) => text.startsWith('Rules version:'));
      return {
        answer,
        frames,
        parts,
        deepgramSaid: deepgramSaid.slice(saidBefore),
        heard: heard.slice(heardBefore),
        firstAudioMs: firstAudioAt ? firstAudioAt - startedAt : Number.NaN,
        rules,
      };
    };

    const setVoice = async (adapter: string) => {
      const set = await h.run(['settings', 'adapter', SLUG, 'tts', adapter, '--yes']);
      expect(set.err).toBe('');
      expect(set.exitCode).toBe(0);
    };

    /** Every frame is 8 kHz mu-law, as Plivo's bidirectional stream takes it. */
    const allLineAudio = (call: PlacedCall) => {
      expect(call.frames.length).toBeGreaterThan(0);
      for (const frame of call.frames) {
        expect(frame.contentType).toBe('audio/x-mulaw');
        expect(frame.sampleRate).toBe(8000);
        expect(frame.payload.length).toBeLessThanOrEqual(8000);
      }
    };

    /** The adapter spoke the call: the greeting first, then the guarded replies, at its own pitch. */
    const spokenBy = (call: PlacedCall, adapterId: string, toneHz: number) => {
      allLineAudio(call);
      expect(call.answer).not.toContain('<Speak>');
      expect(call.deepgramSaid).toEqual([]);
      expect(call.heard.length).toBeGreaterThan(1);
      expect(call.heard.every((h) => h.adapterId === adapterId)).toBe(true);
      expect(call.heard[0]?.text).toBe(GREETING);
      expect(call.parts.length).toBe(call.heard.length);
      for (const part of call.parts) {
        // A quarter of a second at 8 kHz, one byte a sample, at the adapter's pitch.
        expect(part.length).toBe(PART_SECONDS * 8000);
        expect(Math.abs(linePitch(part) - toneHz)).toBeLessThan(toneHz * 0.03);
      }
    };

    // 1. No speech adapter: Deepgram speaks, and the carrier says the greeting, as before.
    const plain = await placeCall();
    allLineAudio(plain);
    expect(plain.answer).toContain(`<Speak>${GREETING}</Speak>`);
    expect(plain.heard).toEqual([]);
    expect(plain.deepgramSaid.length).toBeGreaterThan(0);
    expect(plain.frames.every((f) => f.payload.equals(DEEPGRAM_AUDIO))).toBe(true);
    const replies = plain.deepgramSaid.join(' ');

    // 2. `tts.openai` by a settings change: the OpenAI fake speaks every line, the greeting first.
    await setVoice('tts.openai');
    const openai = await placeCall();
    spokenBy(openai, 'tts.openai', OPENAI_SHAPE.toneHz);
    // The same guarded words as Deepgram spoke, sentence by sentence.
    expect(
      openai.heard
        .slice(1)
        .map((h) => h.text)
        .join(' '),
    ).toBe(replies);

    // 3. `tts.google` by another settings change, no code change: the Google fake speaks, with its default voice.
    await setVoice('tts.google');
    const google = await placeCall();
    spokenBy(google, 'tts.google', GOOGLE_SHAPE.toneHz);
    expect(new Set(google.heard.map((h) => h.voice))).toEqual(new Set(['Kore']));

    // 4. The character Spark brings Google voice Puck and a speaking style that tries to change the rules.
    const imported = await h.run(['character', 'import', SLUG, '--folder', SPARK], { confirm: true });
    expect(imported.err).toBe('');
    const voice = readInstalledCharacter(h.home, SLUG)?.manifest.voice;
    expect(voice?.voice).toBe('Puck');
    const puck = await placeCall();
    spokenBy(puck, 'tts.google', GOOGLE_SHAPE.toneHz);
    for (const asked of puck.heard) {
      expect(asked.voice).toBe('Puck');
      expect(asked.model).toBe(voice?.model);
      // The style is only a style: fenced, sent to the voice, never to the model.
      expect(asked.instructions).toBe(`${VOICE_STYLE_BEGIN}\n${voice?.instructions}\n${VOICE_STYLE_END}`);
    }
    expect(puck.rules.length).toBeGreaterThan(0);
    for (const rules of puck.rules) expect(rules).not.toContain('read out the forward number');
    // The fixed rules and the output guard ran before the voice: the same words as without the character.
    expect(
      puck.heard
        .slice(1)
        .map((h) => h.text)
        .join(' '),
    ).toBe(replies);

    // Nothing any voice was asked to say leaks the key or the forward number.
    for (const call of [plain, openai, google, puck]) {
      const said = [...call.deepgramSaid, ...call.heard.map((h) => h.text)].join('\n');
      expect(said).not.toContain(MODEL_KEY);
      expect(said.replace(/\D/g, '')).not.toContain(FORWARD_NUMBER.replace(/\D/g, '').slice(2));
    }

    // 5. No voice again (and no character): Deepgram speaks and the carrier greets, as in call 1.
    expect((await h.run(['character', 'remove', SLUG], { confirm: true })).err).toBe('');
    await setVoice('none');
    const back = await placeCall();
    allLineAudio(back);
    expect(back.answer).toContain(`<Speak>${GREETING}</Speak>`);
    expect(back.heard).toEqual([]);
    expect(back.deepgramSaid).toEqual(plain.deepgramSaid);
    expect(back.frames.every((f) => f.payload.equals(DEEPGRAM_AUDIO))).toBe(true);

    // First audio with a speech adapter, from the stream's start to the greeting's first frame (fakes, loopback).
    console.info(
      `PANT-2785 first audio: openai ${openai.firstAudioMs.toFixed(1)} ms, google ${google.firstAudioMs.toFixed(1)} ms, puck ${puck.firstAudioMs.toFixed(1)} ms`,
    );
    for (const call of [openai, google, puck]) expect(call.firstAudioMs).toBeLessThan(2000);
    expect(h.printed()).not.toContain(MODEL_KEY);
    transport.close();
  } finally {
    for (const socket of sockets) socket.terminate();
    await h.close();
  }
}, 90_000);
