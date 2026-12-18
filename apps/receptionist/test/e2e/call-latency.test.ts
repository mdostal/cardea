// PANT-2789. Observe the carrier boundary: sending text to the relay is too early to count as audio.
import { setTimeout as delay } from 'node:timers/promises';
import type { LlmAdapter, TtsAdapter } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { mediaBridge } from '../../src/adapters/channel/phone-plivo/media.js';
import { adapterSpeech } from '../../src/adapters/channel/phone-plivo/voice.js';
import { createRelaySession } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import type { PublicSocket } from '../../src/contracts/public-routes.js';
import { createEventBus, runtimeEventSink } from '../../src/events/index.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { fakeVoice, OPENAI_SHAPE } from '../support/fake-tts.js';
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
  const bridge = mediaBridge(socket, 'stream', 'call', speech);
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
  process.stdout.write(`Call latency (ms) ${JSON.stringify({ firstAudioMs, bargeStopMs, turns })}\n`);
  for (const limit of [firstAudioMs, bargeStopMs]) expect(Number.isSafeInteger(limit) && limit >= 0).toBe(true);
  for (const turn of turns) {
    expect(turn.firstAudioMs).toBeGreaterThanOrEqual(110);
    expect(turn.bargeStopMs).toBeGreaterThanOrEqual(15);
    expect(turn.firstAudioMs).toBeLessThanOrEqual(firstAudioMs);
    expect(turn.bargeStopMs).toBeLessThanOrEqual(bargeStopMs);
  }
});
