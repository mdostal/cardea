// The Gemini Live voice runtime (PANT-2921, proposed D82): a speech-to-speech runtime on the Plivo
// phone path. Live hears the caller and speaks; the conversation's realtime governor decides, in
// code, what may be heard and what may be done (D38). The phone channel hands over its raw media
// stream (`bindMedia`), and `attach` with the same session id starts the call on it.
import type { Clock, RealtimeCostMapping, TerminateOptions } from '@cardea/conversation';
import WebSocket from 'ws';
import type { RuntimeCapabilities, VoiceRuntimeAdapter } from '../../../contracts/index.js';
import type { RoomSoundMixer } from '../../../room-sound/mixer.js';
import type { RelayLog, RelayTimers } from '../carrier-speech/session.js';
import type { LiveKitPhone } from '../livekit/phone.js';
import type { GateMode } from './gate.js';
import {
  type CallerListen,
  createLiveCallSession,
  type LiveCallSession,
  type LiveConnect,
  type LiveSocket,
  type MediaSocket,
  type PcmMedia,
  type RealtimeSetupSource,
} from './session.js';
import type { LiveWire } from './wire.js';

export const GEMINI_LIVE_RUNTIME_ID = 'voice_runtime.gemini_live';

export const GEMINI_LIVE_CAPABILITIES: RuntimeCapabilities = Object.freeze({
  warmTransfer: false,
  // The Plivo path records no audio in this version.
  audioRecording: false,
  bargeIn: true,
  textOnlyTurns: false,
  // Lines outside Live (scripted, an operator's) are spoken by the TTS voice.
  operatorSpeech: true,
  speechToSpeech: true,
});

/**
 * Cost units per token for Live (L11). Provisional: the same proxy as the text model (D40), input 1
 * and output 4, for text and audio alike, until story C weighs audio from measured calls. A normal
 * five-minute call then stays well inside `firstNumberLimits.maxCostUnits`, and a runaway does not.
 */
export const GEMINI_LIVE_COST_MAPPING: RealtimeCostMapping = Object.freeze({
  inputText: 1,
  inputAudio: 1,
  outputText: 4,
  outputAudio: 4,
});

/** The close code a socket gets when the runtime is shutting down ("try again later"). */
const TRY_AGAIN_LATER = 1013;

/** The phone's media stream for one call, and the channel's own speech for when Live is closed. */
export interface LiveMedia<T = MediaSocket> {
  roomSound?: () => Promise<RoomSoundMixer | undefined>;
  socket: T;
  streamId: string;
  /** The channel's speech provider: lines are spoken with it when no TTS voice is set, and it transcribes a held call. */
  speech?: { speak(text: string, signal: AbortSignal): Promise<Buffer>; listen: CallerListen };
}

export interface GeminiLiveDeps {
  /** The adapter this runtime is, when it is not Gemini Live: another provider's live voice (PANT-3626). */
  runtimeId?: string;
  clock: Clock;
  timers: RelayTimers;
  log?: RelayLog;
  /** A wire per Live session (wire.ts). */
  wire(): Promise<LiveWire>;
  connect?: LiveConnect;
  voice: string;
  gate: GateMode;
  /** The receptionist's TTS voice, as 8 kHz mu-law. Absent, the channel's own speech speaks the lines. */
  speak?(text: string, signal: AbortSignal): Promise<Buffer>;
}

export interface GeminiLiveRuntime extends VoiceRuntimeAdapter {
  readonly costMapping: RealtimeCostMapping;
  /** Hands over the phone's media stream for a session id; `attach` with the same id starts the call on it. */
  bindMedia(sessionId: string, media: LiveMedia<MediaSocket | PcmMedia>): void;
  session(sessionId: string): LiveCallSession | undefined;
  handOff(sessionId: string, targetId: string, opts?: { speak?: string }): Promise<void>;
  /** An operator holds the call: Live is closed until `release`. */
  take(sessionId: string): Promise<void>;
  release(sessionId: string): Promise<void>;
  /** The receptionist's settings changed: the session restarts at its next turn boundary. */
  restart(sessionId: string): void;
  /**
   * The receptionist's voices, once its wiring resolved them: the Live voice (its setting or its
   * character's) and the TTS voice that speaks its fixed lines. Calls started later use them.
   */
  useVoice(voice: { live?: string; speak?: (text: string, signal: AbortSignal) => Promise<Buffer> }): void;
  hold(): () => void;
}

/** True for a runtime that takes the phone's raw media stream. */
export function takesMedia(runtime: object): runtime is GeminiLiveRuntime | LiveKitPhone {
  return (runtime as Partial<GeminiLiveRuntime>).bindMedia !== undefined;
}

/** Cardea's own socket to Live, with `ws` (D33): frames before the handshake wait for it. */
export const wsConnect: LiveConnect = (url, headers) => {
  const ws = new WebSocket(url, { headers: { ...headers }, handshakeTimeout: 8000, maxPayload: 8 * 1024 * 1024 });
  const waiting: string[] = [];
  ws.on('open', () => {
    for (const frame of waiting.splice(0)) ws.send(frame);
  });
  // An error is followed by a close; the session acts on the close.
  ws.on('error', () => {});
  const socket: LiveSocket = {
    onMessage(cb) {
      ws.on('message', (data) => cb(Array.isArray(data) ? Buffer.concat(data).toString() : data.toString()));
    },
    onClose(cb) {
      ws.on('close', (code, reason) => cb(code, reason.toString('utf8').slice(0, 300)));
    },
    send(frame) {
      if (ws.readyState === WebSocket.CONNECTING) waiting.push(frame);
      else if (ws.readyState === WebSocket.OPEN) ws.send(frame);
    },
    close() {
      if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close(1000);
    },
  };
  return socket;
};

export function createGeminiLiveRuntime(deps: GeminiLiveDeps): GeminiLiveRuntime {
  const runtimeId = deps.runtimeId ?? GEMINI_LIVE_RUNTIME_ID;
  const pending = new Map<string, LiveMedia<MediaSocket | PcmMedia>>();
  const sessions = new Map<string, LiveCallSession>();
  const holds = new Set<Promise<void>>();
  let draining = false;
  const closed = (): boolean => draining && holds.size === 0;
  let voice = deps.voice;
  let speakLines = deps.speak;

  const live = (sessionId: string): LiveCallSession => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw new Error(`${runtimeId} has no live session with this id`);
    return session;
  };

  return {
    runtimeId,
    capabilities: GEMINI_LIVE_CAPABILITIES,
    costMapping: GEMINI_LIVE_COST_MAPPING,

    bindMedia(sessionId, media) {
      if (closed()) {
        media.socket.close(TRY_AGAIN_LATER);
        throw new Error(`${runtimeId} is shutting down and takes no new session`);
      }
      if (pending.has(sessionId) || sessions.has(sessionId)) {
        media.socket.close(TRY_AGAIN_LATER);
        throw new Error(`${runtimeId} already has a stream for this session`);
      }
      pending.set(sessionId, media);
      media.socket.onClose(() => {
        if (pending.get(sessionId) === media) pending.delete(sessionId);
      });
    },

    session: (sessionId) => sessions.get(sessionId),

    async attach({ sessionId, contact, conversation, onEvent }) {
      if (closed()) throw new Error(`${runtimeId} is shutting down and takes no new session`);
      const media = pending.get(sessionId);
      if (!media) throw new Error(`${runtimeId} has no stream bound for this session`);
      // Without the governor no speech-to-speech conversation runs (the contract's rule).
      if (conversation.realtime === undefined) {
        throw new Error(`${runtimeId} needs a conversation with a realtime governor`);
      }
      pending.delete(sessionId);
      const speak = 'onInput' in media.socket ? media.socket.synthesize : (speakLines ?? media.speech?.speak);
      if (speak === undefined) throw new Error(`${runtimeId} needs a voice for its fixed lines`);
      const session = createLiveCallSession({
        streamId: media.streamId,
        contact,
        conversation: conversation as typeof conversation & RealtimeSetupSource,
        media: media.socket,
        wire: deps.wire,
        connect: deps.connect ?? wsConnect,
        voice,
        gate: deps.gate,
        speak,
        ...(media.speech ? { listen: media.speech.listen } : {}),
        clock: deps.clock,
        timers: deps.timers,
        onEvent,
        ...(deps.log ? { log: deps.log } : {}),
      });
      sessions.set(sessionId, session);
      void session.done.then(() => sessions.delete(sessionId));
    },

    async speak(sessionId, text) {
      live(sessionId).speak(text);
    },

    async handOff(sessionId, targetId, opts) {
      live(sessionId).handOff(targetId, opts);
    },

    async take(sessionId) {
      live(sessionId).take();
    },

    async release(sessionId) {
      sessions.get(sessionId)?.release();
    },

    restart(sessionId) {
      sessions.get(sessionId)?.restart();
    },

    useVoice(given) {
      if (given.live !== undefined) voice = given.live;
      if (given.speak !== undefined) speakLines = given.speak;
    },

    async terminate(sessionId: string, reasonCode: string, opts?: TerminateOptions) {
      const session = sessions.get(sessionId);
      if (session) return session.terminate(reasonCode, opts);
      const media = pending.get(sessionId);
      if (media) {
        pending.delete(sessionId);
        if (media.socket.isOpen()) media.socket.close(1000);
      }
    },

    hold() {
      let letGo: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        letGo = resolve;
      });
      holds.add(held);
      return () => {
        holds.delete(held);
        letGo();
      };
    },

    async dispose() {
      draining = true;
      while (holds.size > 0) await Promise.all(holds);
      for (const [sessionId, media] of pending) {
        pending.delete(sessionId);
        if (media.socket.isOpen()) media.socket.close(TRY_AGAIN_LATER);
      }
      await Promise.all([...sessions.values()].map((session) => session.done));
    },
  };
}
