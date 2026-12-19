// The LiveKit voice runtime (s1-livekit-runtime). LiveKit Agents does the
// speech-to-text, voice activity detection and text-to-speech in its worker;
// the engine is the only brain (the worker's LLM node calls back over the
// link). No warm transfer, and no audio
// is recorded (transcript only).
import type { TerminateOptions } from '@cardea/conversation';
import { RoomServiceClient } from 'livekit-server-sdk';
import type { RuntimeCapabilities, VoiceRuntimeAdapter } from '../../../contracts/index.js';
import type { CardeaLink } from './link.js';
import { createVoiceSession, type VoiceLog, type VoiceSession, type VoiceTimers } from './session.js';

export const LIVEKIT_RUNTIME_ID = 'voice_runtime.livekit';

export const LIVEKIT_CAPABILITIES: RuntimeCapabilities = Object.freeze({
  warmTransfer: false,
  audioRecording: false,
  bargeIn: true,
  textOnlyTurns: false,
  // The worker can say a line at any time (the link's `say` message), but nothing here drives it yet.
  operatorSpeech: false,
  speechToSpeech: false,
});

/** How long `terminate` waits for the server to delete the room; past it the call returns anyway. */
export const ROOM_DELETE_DEADLINE_MS = 450;

/** The slice of the server SDK's room service the runtime uses. */
export interface RoomControl {
  deleteRoom(room: string): Promise<void>;
}

export interface LiveKitRuntimeDeps {
  phone?: boolean;
  rooms: RoomControl;
  timers: VoiceTimers;
  labelOf?(targetId: string): string | undefined;
  /** How long a turn runs before the caller hears the wait line; default `WAIT_LINE_AFTER_MS`. */
  waitLineAfterMs?: number;
  log?: VoiceLog;
}

/**
 * The runtime adapter plus the call the local glue needs: `bindLink` hands
 * over a worker job's link and room for a session id, and `attach` with the
 * same id starts the session on it.
 */
export interface LiveKitRuntime extends VoiceRuntimeAdapter {
  bindLink(sessionId: string, link: CardeaLink, room: string): void;
  /** The live session, to greet the caller and await `done`. */
  session(sessionId: string): VoiceSession | undefined;
}

/** The room service on the local server, over its loopback HTTP address. */
export function roomServiceFor(httpUrl: string, apiKey: string, apiSecret: string): RoomControl {
  const client = new RoomServiceClient(httpUrl, apiKey, apiSecret);
  return { deleteRoom: (room) => client.deleteRoom(room) };
}

const quietLog: VoiceLog = { warn: () => {} };

export function createLiveKitRuntime(deps: LiveKitRuntimeDeps): LiveKitRuntime {
  const log = deps.log ?? quietLog;
  const pending = new Map<string, { link: CardeaLink; room: string }>();
  const sessions = new Map<string, { session: VoiceSession; room: string; link: CardeaLink }>();
  const terminations = new Map<string, Promise<void>>();
  const deletedRooms = new Set<string>();
  const draining = false;

  /** Resolves after `ms` on the injected timers (which have intervals only). */
  const after = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const handle = deps.timers.setInterval(() => {
        deps.timers.clearInterval(handle);
        resolve();
      }, ms);
    });

  /** Deletes a room once; it cuts the audio for everyone in it at once. Never waits past the deadline. */
  const deleteRoomOnce = async (room: string): Promise<void> => {
    if (deletedRooms.has(room)) return;
    deletedRooms.add(room);
    const deletion = deps.rooms.deleteRoom(room).catch((error: unknown) => {
      log.warn({ err: (error as Error).message }, 'room delete failed');
    });
    await Promise.race([deletion, after(ROOM_DELETE_DEADLINE_MS)]);
  };

  return {
    runtimeId: LIVEKIT_RUNTIME_ID,
    capabilities: LIVEKIT_CAPABILITIES,

    bindLink(sessionId, link, room) {
      if (draining) {
        link.close();
        throw new Error(`${LIVEKIT_RUNTIME_ID} is shutting down and takes no new session`);
      }
      if (pending.has(sessionId) || sessions.has(sessionId)) {
        link.close();
        throw new Error(`${LIVEKIT_RUNTIME_ID} already has a link for this session`);
      }
      pending.set(sessionId, { link, room });
      // A caller who leaves before the session starts leaves nothing behind.
      link.onClose(() => {
        if (pending.get(sessionId)?.link === link) pending.delete(sessionId);
      });
    },

    session: (sessionId) => sessions.get(sessionId)?.session,

    async attach({ sessionId, contact, conversation, onEvent }) {
      if (draining) throw new Error(`${LIVEKIT_RUNTIME_ID} is shutting down and takes no new session`);
      const bound = pending.get(sessionId);
      if (!bound) throw new Error(`${LIVEKIT_RUNTIME_ID} has no link bound for this session`);
      pending.delete(sessionId);
      const session = createVoiceSession(bound.link, conversation, {
        contact,
        phone: deps.phone;
        timers: deps.timers,
        onEvent,
        labelOf: deps.labelOf,
        waitLineAfterMs: deps.waitLineAfterMs,
        log: deps.log,
      });
      sessions.set(sessionId, { session, room: bound.room, link: bound.link });
      void session.done.then(() => {
        sessions.delete(sessionId);
        // An ordinary end lets the worker finish its closing line; the room goes once the worker has left.
        if (!bound.link.isOpen()) void deleteRoomOnce(bound.room);
        else bound.link.onClose(() => void deleteRoomOnce(bound.room));
      });
    },

    terminate(sessionId: string, reasonCode: string, opts?: TerminateOptions) {
      const existing = terminations.get(sessionId);
      if (existing) return existing;
      const live = sessions.get(sessionId);
      const bound = live ?? pending.get(sessionId);
      if (!bound) return Promise.resolve();
      pending.delete(sessionId);
      live?.session.terminate(reasonCode, opts);
      const done = deleteRoomOnce(bound.room);
      terminations.set(sessionId, done);
      return done;
    },

    async dispose() {
      draining = true;
      for (const [sessionId, bound] of pending) {
        pending.delete(sessionId);
        bound.link.close();
      }
      // The drain rule: live sessions run to their end.
      await Promise.all([...sessions.values()].map((live) => live.session.done));
    },
  };
}
