// The voice runtime conformance driver for Gemini Live (PANT-2921): the suite's scripted conversation
// stands behind the fake Live server. When the runtime gives the governor a caller turn, the scripted
// model answers it, and the fake server speaks that answer (and calls `end` when the model ended).
// The caller is a fake Plivo stream. Test-only; nothing here calls Google or Plivo.
import {
  type ContactRef,
  createDeterministicMonitor,
  createRealtimeGovernor,
  defaultLimits,
  type RealtimeGovernor,
} from '@cardea/conversation';
import {
  createGeminiLiveRuntime,
  GEMINI_LIVE_COST_MAPPING,
} from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import type { LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import type { DriverCall, VoiceRuntimeDriver } from '../conformance/voice-runtime.suite.js';
import { createFakeLive, createFakePhone, createVoiceBook, FAKE_MS_PER_CHAR } from './fake-live.js';
import { settle } from './fake-relay.js';
import { LIVE_LINES, LIVE_RULES, STEP_MS } from './gemini-live-rig.js';
import { fakeClock } from './scripted-conversation.js';

/** How long a caller's line is given to be answered and played: the longest scripted reply fits. */
const ANSWER_MS = 6000;

export function geminiLiveDriver(): VoiceRuntimeDriver {
  const time = fakeClock();
  const book = createVoiceBook();
  const fake = createFakeLive(book, time.timers);
  const runtime = createGeminiLiveRuntime({
    clock: time.clock,
    timers: time.timers,
    voice: 'Puck',
    gate: 'strict',
    wire: () =>
      createLiveWire({
        apiKey: 'fake-key-not-real',
        model: 'fake-live-model',
        baseURL: 'http://fake-live.invalid/v1beta',
      }),
    connect: fake.connect,
    speak: async (text) => book.mulaw(text),
  });
  let calls = 0;

  const elapse = async (ms: number): Promise<void> => {
    await settle();
    for (let gone = 0; gone < ms; gone += STEP_MS) {
      time.elapse(Math.min(STEP_MS, ms - gone));
      await settle();
    }
  };

  return {
    runtime,
    elapse,
    async call(conversation: LiveConversation, contact: ContactRef): Promise<DriverCall> {
      const sessionId = conversation.sessionId;
      const phone = createFakePhone(book, time.clock, `stream-fixture-${++calls}`);
      const limits = { ...defaultLimits, maxCostUnits: 1_000_000, maxSilenceMs: 600_000 };
      const governor = createRealtimeGovernor(
        {
          limits,
          clock: time.clock,
          allowedTargets: [],
          scriptedLines: LIVE_LINES,
          guard: { protectedTexts: [LIVE_RULES], confidentialTexts: [], forbiddenSubstrings: [], maxOutputChars: 600 },
          monitor: createDeterministicMonitor({ limits, clock: time.clock }),
          costMapping: GEMINI_LIVE_COST_MAPPING,
        },
        { sessionId, contact },
      );

      // The scripted model answers the turn the runtime gave the governor; the fake server says it.
      const answer = async (turn: Parameters<LiveConversation['handler']>[0]): Promise<void> => {
        let say = '';
        let ends = false;
        for await (const event of conversation.handler(turn, governor.signal)) {
          if (event.type === 'reply') {
            say += event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
          } else if (event.type === 'end') ends = true;
        }
        const live = fake.latest();
        await live.reply(say, { turnComplete: false });
        if (ends) live.toolCall('end', { reason: 'completed' });
        live.send({ serverContent: { generationComplete: true, turnComplete: true } });
      };
      const realtime: RealtimeGovernor = {
        ...governor,
        observe(input) {
          const verdict = governor.observe(input);
          if (input.type === 'heard' && verdict.verdict === 'allow') void answer(input.turn);
          return verdict;
        },
      };
      const live: LiveConversation & { realtimeInstructions: string } = {
        sessionId,
        handler: conversation.handler,
        signal: governor.signal,
        tick: () => undefined,
        outcome: () => governor.outcome(),
        finish: conversation.finish,
        ...(conversation.noteInterrupted ? { noteInterrupted: conversation.noteInterrupted } : {}),
        realtime,
        realtimeInstructions: LIVE_RULES,
      };
      const events: RuntimeEvent[] = [];
      runtime.bindMedia(sessionId, { socket: phone.socket, streamId: phone.streamId });
      await runtime.attach({ sessionId, contact, conversation: live, onEvent: (event) => void events.push(event) });
      await elapse(STEP_MS);

      return {
        sessionId,
        events,
        async sayAsCaller(text) {
          const session = fake.latest();
          if (!session.closed) {
            session.hear(text);
            // Live starts its turn with a breath of silence: the runtime then gives the governor the caller's turn.
            const breath = Buffer.alloc(24 * FAKE_MS_PER_CHAR * 2);
            session.send({
              serverContent: {
                modelTurn: {
                  parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: breath.toString('base64') } }],
                },
              },
            });
          }
          await elapse(ANSWER_MS);
        },
        async hangUp() {
          phone.hangUp();
          await elapse(STEP_MS);
        },
        readSpoken: () => phone.spoken(),
      };
    },
    async dispose() {
      await runtime.dispose();
    },
  };
}
