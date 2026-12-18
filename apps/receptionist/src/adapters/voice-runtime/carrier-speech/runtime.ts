// The carrier-run speech voice runtime (s1-carrier-speech-runtime). The
// carrier does speech-to-text and text-to-speech; this runtime moves text
// turns between the carrier's relay socket and the engine. Text only: no
// audio passes through here, and cold transfer only (the channel dials on
// `end`). The carrier holds the call's audio, so it can record it:
// `audioRecording` says so, and the recording itself is the carrier's call
// recording service, driven from src/recording (s1-recording-minimum).
import type { Clock, TerminateOptions } from '@cardea/conversation';
import type { RuntimeCapabilities, VoiceRuntimeAdapter } from '../../../contracts/index.js';
import { createRelaySession, type RelayLog, type RelaySession, type RelaySocket, type RelayTimers } from './session.js';

export const CARRIER_SPEECH_RUNTIME_ID = 'voice_runtime.carrier_speech';

export const CARRIER_SPEECH_CAPABILITIES: RuntimeCapabilities = Object.freeze({
  warmTransfer: false,
  audioRecording: true,
  bargeIn: true,
  textOnlyTurns: true,
  // The relay speaks a `text` message whenever one arrives; it does not have to answer a prompt.
  operatorSpeech: true,
  speechToSpeech: false,
});

/** The socket a closed or draining runtime refuses gets this close code ("try again later"). */
const TRY_AGAIN_LATER = 1013;

export interface CarrierSpeechDeps {
  clock: Clock;
  timers: RelayTimers;
  log?: RelayLog;
  maxDtmfPerMinute?: number;
  interruptible?: boolean;
  /** How long a turn runs before the caller hears the wait line; default `WAIT_LINE_AFTER_MS`. */
  waitLineAfterMs?: number;
}

/**
 * The runtime adapter plus the one call the phone channel needs: `bindSocket`
 * hands over the carrier's socket for a session id, and `attach` with the
 * same id starts the session on it.
 */
export interface CarrierSpeechRuntime extends VoiceRuntimeAdapter {
  bindSocket(sessionId: string, socket: RelaySocket): void;
  /** The live session, for the channel to read the carrier's `setup` and await `done`. */
  session(sessionId: string): RelaySession | undefined;
  /**
   * Ends the relay session with a forward handoff for a configured target id (the operator puts the
   * call through). Rejects when the session is not live.
   */
  handOff(sessionId: string, targetId: string, opts?: { speak?: string }): Promise<void>;
  /**
   * A call is up that may open another session (after a forward nobody took, or once a meeting let the
   * receptionist in): until the returned function is called, `dispose` waits and sessions still start.
   */
  hold(): () => void;
}

export function createCarrierSpeechRuntime(deps: CarrierSpeechDeps): CarrierSpeechRuntime {
  const pending = new Map<string, RelaySocket>();
  const sessions = new Map<string, RelaySession>();
  let draining = false;
  const holds = new Set<Promise<void>>();
  /** Takes no new session: shutting down, with no call up that needs one. */
  const closed = (): boolean => draining && holds.size === 0;

  const live = (sessionId: string): RelaySession => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw new Error(`${CARRIER_SPEECH_RUNTIME_ID} has no live session with this id`);
    return session;
  };

  return {
    runtimeId: CARRIER_SPEECH_RUNTIME_ID,
    capabilities: CARRIER_SPEECH_CAPABILITIES,

    bindSocket(sessionId, socket) {
      if (closed()) {
        socket.close(TRY_AGAIN_LATER);
        throw new Error(`${CARRIER_SPEECH_RUNTIME_ID} is shutting down and takes no new session`);
      }
      if (pending.has(sessionId) || sessions.has(sessionId)) {
        socket.close(TRY_AGAIN_LATER);
        throw new Error(`${CARRIER_SPEECH_RUNTIME_ID} already has a socket for this session`);
      }
      pending.set(sessionId, socket);
      // A caller who hangs up before the session starts leaves nothing behind.
      socket.onClose(() => {
        if (pending.get(sessionId) === socket) pending.delete(sessionId);
      });
    },

    session: (sessionId) => sessions.get(sessionId),

    async attach({ sessionId, contact, conversation, onEvent }) {
      if (closed()) throw new Error(`${CARRIER_SPEECH_RUNTIME_ID} is shutting down and takes no new session`);
      const socket = pending.get(sessionId);
      if (!socket) throw new Error(`${CARRIER_SPEECH_RUNTIME_ID} has no socket bound for this session`);
      pending.delete(sessionId);
      const session = createRelaySession(socket, conversation, {
        contact,
        clock: deps.clock,
        timers: deps.timers,
        onEvent,
        maxDtmfPerMinute: deps.maxDtmfPerMinute,
        interruptible: deps.interruptible,
        waitLineAfterMs: deps.waitLineAfterMs,
        log: deps.log,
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

    async terminate(sessionId: string, reasonCode: string, opts?: TerminateOptions) {
      const session = sessions.get(sessionId);
      if (session) return session.terminate(reasonCode, opts);
      const socket = pending.get(sessionId);
      if (socket) {
        pending.delete(sessionId);
        if (socket.isOpen()) socket.close(1000);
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
      // The drain rule: a call that is up keeps the runtime until it ends.
      while (holds.size > 0) await Promise.all(holds);
      for (const [sessionId, socket] of pending) {
        pending.delete(sessionId);
        if (socket.isOpen()) socket.close(TRY_AGAIN_LATER);
      }
      // The drain rule: live sessions run to their end.
      await Promise.all([...sessions.values()].map((session) => session.done));
    },
  };
}
