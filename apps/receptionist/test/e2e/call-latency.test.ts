// PANT-2789. Observe the carrier boundary: sending text to the relay is too early to count as audio.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LlmAdapter, TtsAdapter } from '@cardea/conversation';
import { Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { mediaBridge } from '../../src/adapters/channel/phone-plivo/media.js';
import { adapterSpeech } from '../../src/adapters/channel/phone-plivo/voice.js';
import { createAiSdkLlm } from '../../src/adapters/llm/ai-sdk.js';
import { MODEL_SUGGESTIONS } from '../../src/adapters/llm/models.js';
import { createOpenAiSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { OpenAiSpeechSettingsSchema, SPEECH_MAX_CHARS, TTS_OPENAI_ID } from '../../src/adapters/tts/openai.js';
import { createRelaySession } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import type { PublicSocket } from '../../src/contracts/public-routes.js';
import { createEventBus, runtimeEventSink } from '../../src/events/index.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { fakeVoice, OPENAI_SHAPE, toneWav } from '../support/fake-tts.js';
import { decisionRequest, MOCK_DECISION, mockLlm, textResult } from '../support/mock-model.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';

const script = ['Can I leave a message?', 'Please tell the studio I will call back.'];

async function call(model: LlmAdapter, voice: TtsAdapter) {
  const conversation = createScriptedConversation(async (history, signal) => {
    const request = decisionRequest({ signal, timeoutMs: 30000 });
    request.input.context = [{ type: 'text', origin: 'party', text: history.at(-1)?.text ?? '' }];
    const { value } = await model.generate(request);
    if (!value.say?.trim()) throw new Error('Model returned no line');
    return { say: value.say };
  });
  const ref = {
    scopeId: 'latency',
    sessionId: conversation.sessionId,
    channel: { id: 'phone-plivo', kind: 'live' as const },
  };
  const clock = { now: Date.now };
  const bus = createEventBus({ clock });
  const emit = runtimeEventSink(bus, ref);
  // Join scripted input and carrier acknowledgements to this session's runtime stream on one monotonic clock.
  const events: { name: string; at: number }[] = [];
  const record = (name: string) => events.push({ name, at: performance.now() });
  bus.subscribe(ref, (event) => {
    if (event.type === 'runtime.signal' && ['first_audio', 'barge_in'].includes(event.data.signal))
      record(event.data.signal);
  });

  const closed: (() => void)[] = [];
  let open = true;
  let playing = false;
  const socket: PublicSocket = {
    onMessage() {},
    onClose: (fn) => closed.push(fn),
    isOpen: () => open,
    close() {
      if (!open) return;
      open = false;
      for (const fn of closed) fn();
    },
    send(frame) {
      const message = JSON.parse(frame);
      if (message.event === 'playAudio' && !playing && Buffer.from(message.media.payload, 'base64').length) {
        playing = true;
        emit({ type: 'first_audio', atMs: Date.now() });
      }
      if (message.event === 'clearAudio' && playing) {
        playing = false;
        record('clearAudio');
      }
    },
  };
  const speech = adapterSpeech(voice, {
    listen(receive) {
      return {
        audio(bytes) {
          const text = bytes.toString();
          // Recognition takes time even on an interim (interruption) frame.
          setTimeout(() => {
            if (open) receive(text, text !== 'Wait');
          }, 20);
        },
        close() {},
      };
    },
    async speak() {
      throw new Error('Unexpected speech fallback');
    },
  });
  const replies: { answerMs: number; soundMs: number }[] = [];
  const bridge = mediaBridge(socket, 'stream', 'call', speech, true, undefined, (took) => replies.push(took));
  const session = createRelaySession(bridge.relay, conversation, {
    clock,
    timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    onEvent: emit,
    // Time the model reply even on a slow live run, never the fixed wait line.
    waitLineAfterMs: 45000,
  });
  const inbound = (text: string) =>
    bridge.frame(
      JSON.stringify({
        event: 'media',
        streamId: 'stream',
        media: { track: 'inbound', payload: Buffer.from(text).toString('base64') },
      }),
    );
  try {
    const turns = [];
    for (const text of script) {
      const start = events.length;
      record('end_of_speech');
      inbound(text);
      await waitFor(() => playing || !open, 44000);
      expect(open, 'provider or session failure').toBe(true);
      // Leave the checkpoint outstanding so the line is playing when the caller interrupts.
      record('interrupt');
      inbound('Wait');
      await waitFor(() => events.length >= start + 5 || !open, 3000);
      const turn = events.slice(start);
      expect(turn.map((e) => e.name)).toEqual(['end_of_speech', 'first_audio', 'interrupt', 'clearAudio', 'barge_in']);
      const elapsed = (from: number, to: number) => {
        const begin = turn[from];
        const end = turn[to];
        if (!begin || !end) throw new Error('Incomplete call trace');
        return Math.ceil(end.at - begin.at);
      };
      turns.push({ turn: turns.length + 1, firstAudioMs: elapsed(0, 1), bargeStopMs: elapsed(2, 3) });
    }
    expect(conversation.modelCalls).toHaveLength(script.length);
    // PANT-3707: what the log of a real call says about each reply.
    expect(replies).toHaveLength(script.length);
    for (const { answerMs, soundMs } of replies) expect(soundMs).toBeGreaterThanOrEqual(answerMs);
    return turns;
  } finally {
    socket.close(1000);
    expect((await session.done).by).toBe('caller');
  }
}

it('keeps every scripted carrier turn inside the latency budgets (PANT-2789)', async () => {
  const model = mockLlm('openai', async () => {
    await delay(60);
    return textResult(JSON.stringify(MOCK_DECISION));
  });
  const voice = fakeVoice('tts.openai', OPENAI_SHAPE, { model: 'fake', voice: 'tone' }, [], { delayMs: 40 });
  const turns = await call(model.adapter, voice);
  const firstAudioMs = Number(process.env.CARDEA_FIRST_AUDIO_MS ?? 1500);
  const bargeStopMs = Number(process.env.CARDEA_BARGE_STOP_MS ?? 250);
  // PANT-3262: a parallel suite can stall this worker for over a second, so the budgets apply only
  // in the serial test-latency step of scripts/verify (`npm run test:latency`).
  const enforced = process.env.CARDEA_LATENCY_BUDGETS === '1';
  process.stdout.write(`Call latency (ms) ${JSON.stringify({ firstAudioMs, bargeStopMs, enforced, turns })}\n`);
  for (const limit of [firstAudioMs, bargeStopMs]) expect(Number.isSafeInteger(limit) && limit >= 0).toBe(true);
  for (const turn of turns) {
    expect(turn.firstAudioMs).toBeGreaterThanOrEqual(110);
    expect(turn.bargeStopMs).toBeGreaterThanOrEqual(15);
    if (!enforced) continue;
    expect(turn.firstAudioMs).toBeLessThanOrEqual(firstAudioMs);
    expect(turn.bargeStopMs).toBeLessThanOrEqual(bargeStopMs);
  }
});

async function report(out: string, model: string, voice: string, apiKey: Secret, fetchImpl: typeof fetch) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(model)) throw new Error('Invalid model name');
  const settings = OpenAiSpeechSettingsSchema.parse({ voice });
  const llm = createAiSdkLlm({ providerId: 'openai', model, apiKey, fetchImpl });
  const tts = createOpenAiSpeech({
    id: TTS_OPENAI_ID,
    ...settings,
    formats: ['wav'],
    maxChars: SPEECH_MAX_CHARS,
    apiKey,
    fetchImpl,
  });
  const turns = await call(llm, tts);
  mkdirSync(out, { recursive: true });
  const path = join(out, `${model}--${settings.model}--${settings.voice}.json`);
  const data = { measuredAt: new Date().toISOString(), model, speechModel: settings.model, voice, turns };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  return path;
}

it('writes distinct timing-only reports through both OpenAI adapters on offline responses', async () => {
  const out = process.env.CARDEA_HOME;
  if (!out) throw new Error('Missing test home');
  const fake = (async (url: string) => {
    if (url.endsWith('/audio/speech')) return new Response(Buffer.from(toneWav(OPENAI_SHAPE, 0.5)));
    if (!url.endsWith('/responses')) throw new Error('Unexpected endpoint');
    return Response.json({
      id: 'resp_test',
      created_at: 1,
      model: 'test',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_test',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify(MOCK_DECISION), annotations: [] }],
        },
      ],
      usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    });
  }) as typeof fetch;
  const paths = [];
  for (const voice of ['alloy', 'nova']) paths.push(await report(out, 'test', voice, Secret.of('fake-key'), fake));
  expect(new Set(paths).size).toBe(2);
  for (const path of paths) {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    expect(data).toEqual({
      measuredAt: expect.any(String),
      model: 'test',
      speechModel: expect.any(String),
      voice: path.includes('--nova.json') ? 'nova' : 'alloy',
      turns: [1, 2].map((turn) => ({ turn, firstAudioMs: expect.any(Number), bargeStopMs: expect.any(Number) })),
    });
  }
});

it.runIf(process.env.CARDEA_LIVE_LATENCY === '1')('records a real OpenAI model and voice pair', async () => {
  const { CARDEA_LIVE_OPENAI_KEY_FILE: key, CARDEA_LIVE_OUT: out } = process.env;
  if (!key || !out) throw new Error('Set CARDEA_LIVE_OPENAI_KEY_FILE and CARDEA_LIVE_OUT');
  const model = process.env.CARDEA_LIVE_MODEL ?? MODEL_SUGGESTIONS.openai.default;
  const voice = process.env.CARDEA_LIVE_VOICE ?? 'alloy';
  const path = await report(out, model, voice, Secret.of(readFileSync(key, 'utf8').trim()), fetch);
  process.stdout.write(`Latency report written to ${path}\n`);
});
