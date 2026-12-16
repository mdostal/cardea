// The LiveKit agent worker (s1-livekit-runtime): the only file that imports
// `@livekit/agents` and its plugins. It runs as a child process the supervisor
// starts (`node worker.js start`); LiveKit Agents runs each room's job in a
// process of its own. A job does the speech: voice activity detection
// (Silero), speech to text and text to speech (OpenAI). It never calls a
// model: the agent's `llmNode` sends each final transcript over the loopback
// link to Cardea, where the engine answers, and speaks the reply text that
// comes back.
//
// No turn-detector model: its licence (LiveKit Model License) allows use only
// with LiveKit Agents and it is not vendored into this MIT repository; plain
// voice-activity endpointing is used instead.
//
// Read at build time (2026-12-12) from @livekit/agents 1.12.0: the pipeline
// calls `Agent.llmNode` only when the session has an `llm.LLM` instance, so
// the session gets `EngineOnlyLlm`, whose `chat` refuses to run.
//
// Environment (set by the supervisor, nothing else is inherited):
//   LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET   the local dev server and this run's keys
//   CARDEA_VOICE_LINK_PORT, CARDEA_VOICE_LINK_KEY      the loopback link back to Cardea
//   OPENAI_API_KEY                                     the speech provider's key
//   CARDEA_STT_MODEL, CARDEA_TTS_MODEL, CARDEA_TTS_VOICE, CARDEA_ENDPOINTING_MS

import { ReadableStream, type ReadableStreamDefaultController } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import type { Secret } from '@cardea/conversation';
import {
  cli,
  defineAgent,
  initializeLogger,
  type JobContext,
  type JobProcess,
  llm,
  loggerOptions,
  ServerOptions,
  stt,
  type VAD,
  voice,
} from '@livekit/agents';
import * as openai from '@livekit/agents-plugin-openai';
import * as silero from '@livekit/agents-plugin-silero';
import { AudioFrame } from '@livekit/rtc-node';
import type { StreamingStt } from '../../../contracts/meeting.js';
import type { LiveKitSettings } from './descriptor.js';
import { type CardeaMessage, connectLink, speechChange, type WorkerLink } from './link.js';

/** The worker's settings, read once from its environment. */
export interface WorkerEnv {
  linkPort: number;
  linkKey: string;
  sttModel: string;
  ttsModel: string;
  ttsVoice: string;
  endpointingDelayMs: number;
}

export function readWorkerEnv(env: NodeJS.ProcessEnv): WorkerEnv {
  const need = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === '') throw new Error(`the voice worker needs ${name} in its environment`);
    return value;
  };
  const port = Number(need('CARDEA_VOICE_LINK_PORT'));
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error('CARDEA_VOICE_LINK_PORT is not a port');
  const endpointing = Number(env.CARDEA_ENDPOINTING_MS ?? '500');
  return {
    linkPort: port,
    linkKey: need('CARDEA_VOICE_LINK_KEY'),
    sttModel: need('CARDEA_STT_MODEL'),
    ttsModel: need('CARDEA_TTS_MODEL'),
    ttsVoice: need('CARDEA_TTS_VOICE'),
    endpointingDelayMs: Number.isFinite(endpointing) && endpointing >= 0 ? endpointing : 500,
  };
}

/** How long a hangup waits for the closing line to finish playing. */
const HANGUP_PLAYOUT_MAX_MS = 15_000;

/** Satisfies the pipeline's "has an LLM" check; the engine answers through `llmNode`, so this never runs. */
class EngineOnlyLlm extends llm.LLM {
  label(): string {
    return 'cardea.engine';
  }
  chat(): llm.LLMStream {
    throw new Error('the voice worker calls no model: the Cardea engine answers every turn');
  }
}

/** Reply streams for turns sent to Cardea, keyed by turn id, filled from the link. */
class Replies {
  private next = 0;
  private readonly open = new Map<number, ReadableStreamDefaultController<string>>();

  constructor(private readonly link: WorkerLink) {}

  /** Sends one transcript and returns the stream its reply text arrives on. */
  ask(text: string): ReadableStream<string> {
    const id = this.next++;
    return new ReadableStream<string>({
      start: (controller) => {
        this.open.set(id, controller);
        this.link.send({ t: 'turn', id, text });
      },
      cancel: () => {
        this.open.delete(id);
      },
    });
  }

  onMessage(message: CardeaMessage): void {
    if (message.t !== 'chunk' && message.t !== 'turn_done') return;
    const controller = this.open.get(message.id);
    if (!controller) return;
    if (message.t === 'chunk') {
      controller.enqueue(message.text);
      return;
    }
    this.open.delete(message.id);
    controller.close();
  }

  /** Ends every open reply; the link is gone. */
  closeAll(): void {
    for (const controller of this.open.values()) controller.close();
    this.open.clear();
  }
}

function lastUserText(chatCtx: llm.ChatContext): string {
  for (let i = chatCtx.items.length - 1; i >= 0; i--) {
    const item = chatCtx.items[i];
    if (item?.type === 'message' && item.role === 'user') return item.textContent ?? '';
  }
  return '';
}

class EngineAgent extends voice.Agent {
  constructor(private readonly replies: Replies) {
    // The rules live in the engine; the framework is given none.
    super({ instructions: '' });
  }

  override async llmNode(chatCtx: llm.ChatContext): Promise<ReadableStream<string> | null> {
    const text = lastUserText(chatCtx).trim();
    if (text === '') return null;
    return this.replies.ask(text);
  }
}

export default defineAgent({
  prewarm: async (proc: JobProcess) => {
    proc.userData.vad = await silero.VAD.load();
  },
  entry: async (ctx: JobContext) => {
    const env = readWorkerEnv(process.env);
    await ctx.connect();
    await ctx.waitForParticipant();
    const link = await connectLink({ port: env.linkPort, key: env.linkKey, room: ctx.room.name ?? '' });
    const replies = new Replies(link);

    const session = new voice.AgentSession({
      vad: ctx.proc.userData.vad as VAD,
      stt: new openai.STT({ model: env.sttModel }),
      tts: new openai.TTS({ model: env.ttsModel, voice: env.ttsVoice as openai.TTSOptions['voice'] }),
      llm: new EngineOnlyLlm(),
      turnDetection: 'vad',
      voiceOptions: { minEndpointingDelay: env.endpointingDelayMs, maxEndpointingDelay: env.endpointingDelayMs * 4 },
    });

    // The newest speech, so a hangup can let it finish playing first.
    let lastSpeech: voice.SpeechHandle | undefined;
    session.on(voice.AgentSessionEventTypes.SpeechCreated, (ev) => {
      lastSpeech = ev.speechHandle;
    });

    let firstAudioSent = false;
    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev) => {
      if (ev.newState === 'speaking' && !firstAudioSent) {
        firstAudioSent = true;
        link.send({ t: 'first_audio', atMs: Date.now() });
      }
      // Cardea counts silence only while nobody is speaking, so it is told when the agent starts and stops.
      const change = speechChange('agent', ev.oldState, ev.newState);
      if (change) link.send(change);
    });
    // The same for the caller, from voice activity detection: a long answer is not silence.
    session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev) => {
      const change = speechChange('caller', ev.oldState, ev.newState);
      if (change) link.send(change);
    });
    // An interrupted reply is kept with only the words the caller heard; that is the barge-in's heard text.
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (item.type === 'message' && item.role === 'assistant' && item.interrupted) {
        link.send({ t: 'interrupted', heard: item.textContent ?? '' });
      }
    });

    let hangingUp = false;
    const hangUp = async (): Promise<void> => {
      if (hangingUp) return;
      hangingUp = true;
      replies.closeAll();
      await session.close().catch(() => {});
      link.close();
      ctx.shutdown('cardea_hangup');
    };

    link.onMessage((message) => {
      switch (message.t) {
        case 'chunk':
        case 'turn_done':
          replies.onMessage(message);
          return;
        case 'say':
          // A closing or opening line from the engine; it is not the caller's to cut short.
          session.say(message.text, { allowInterruptions: false });
          return;
        case 'hangup':
          // Let what is queued finish playing, then leave.
          void Promise.race([
            lastSpeech?.waitForPlayout() ?? Promise.resolve(),
            new Promise((resolve) => setTimeout(resolve, HANGUP_PLAYOUT_MAX_MS)),
          ])
            .catch(() => {})
            .finally(() => void hangUp());
          return;
      }
    });
    link.onClose(() => void hangUp());

    session.on(voice.AgentSessionEventTypes.Close, () => {
      if (!hangingUp) link.send({ t: 'left' });
      void hangUp();
    });

    await session.start({ agent: new EngineAgent(replies), room: ctx.room });
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cli.runApp(
    new ServerOptions({
      agent: fileURLToPath(import.meta.url),
      wsURL: process.env.LIVEKIT_URL,
      apiKey: process.env.LIVEKIT_API_KEY,
      apiSecret: process.env.LIVEKIT_API_SECRET,
      host: '127.0.0.1',
      port: 0,
      numIdleProcesses: 1,
    }),
  );
}

// Browser meetings already supply isolated audio, so no room or agent job is needed.
export function meetingStt(key: Secret, settings: LiveKitSettings): StreamingStt {
  if (!loggerOptions()) initializeLogger({ pretty: false, level: 'silent' });
  return (final, failed) => {
    const provider = new openai.STT({
      apiKey: key.reveal(),
      model: settings.stt.model,
      useRealtime: true,
      detectLanguage: true,
      turnDetection: { type: 'server_vad', silence_duration_ms: settings.endpointingDelayMs },
    });
    let closed = false;
    provider.on('error', () => {
      if (!closed) failed();
    });
    const stream = provider.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 0, timeoutMs: 3000 } });
    async function read() {
      for await (const event of stream) {
        if (closed) return;
        if (event.type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
          const text = event.alternatives?.[0]?.text.trim();
          if (text) final(text);
        }
      }
    }
    const ended = () => {
      if (!closed) failed();
    };
    void read().then(ended, ended);
    return {
      push(samples) {
        stream.pushFrame(new AudioFrame(samples, 24000, 1, samples.length));
      },
      close() {
        closed = true;
        stream.close();
        void provider.close().catch(() => {});
      },
    };
  };
}
