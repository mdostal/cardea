import type { TriedAssistant } from '../../../contracts/channel.js';
import type { VoiceRuntimeAdapter } from '../../../contracts/index.js';
import { handoffFor } from '../carrier-speech/session.js';
import type { LiveMedia } from '../gemini-live/runtime.js';
import type { CardeaLink } from './link.js';
import { type JoinCaller, phoneLeg } from './phone-leg.js';
import { createLiveKitRuntime, LIVEKIT_CAPABILITIES, LIVEKIT_RUNTIME_ID, type RoomControl } from './runtime.js';
import type { VoiceEnd, VoiceTimers } from './session.js';
import type { TalkJoin } from './talk-server.js';

export interface PhoneServer {
  rooms: RoomControl;
  caller(room: string): JoinCaller;
  /** The join for a meeting bot page (`meet-` rooms, s1-livekit-meetings). */
  page?(room: string): Promise<TalkJoin>;
  /** A new `talk-` room for the operator's voice on the Talk page (PANT-3415). */
  talk?(trying?: TriedAssistant): TalkLeg;
}

/** The operator's voice leg into a new `talk-` room: agent audio at 16 kHz, the operator's at 16 kHz. */
export interface TalkLeg {
  join: JoinCaller;
  /** The engine session id, once the worker's job in the room is bound to a conversation. */
  session: Promise<string>;
  /** Resolves when that conversation has finished, or the room was given up. */
  ended: Promise<void>;
  /** Gives up the room before its conversation started. */
  cancel(): void;
}

/** Shared by the stored Plivo channel and the supervised pair for this desk only.
 * A worker may claim an outstanding room once, never create a conversation. */
export class PhoneRooms {
  constructor(readonly slug: string) {}
  server?: PhoneServer;
  readonly waiting = new Map<string, (link: CardeaLink) => void>();
  accept(room: string, link: CardeaLink) {
    const bind = this.waiting.get(room);
    this.waiting.delete(room);
    if (bind) bind(link);
    else link.close();
  }
}

const homes = new WeakMap<object, Map<string, PhoneRooms>>();
export function phoneRooms(home: object, slug: string) {
  let desks = homes.get(home);
  if (!desks) {
    desks = new Map();
    homes.set(home, desks);
  }
  let rooms = desks.get(slug);
  if (!rooms) {
    rooms = new PhoneRooms(slug);
    desks.set(slug, rooms);
  }
  return rooms;
}

type PhoneEnd = VoiceEnd & { handoff: { kind: string } };
interface PhoneSession {
  done: Promise<PhoneEnd>;
  speak(line: string): void;
  forward(): void;
}

export interface LiveKitPhone extends VoiceRuntimeAdapter {
  bindMedia(id: string, media: LiveMedia): void;
  hold(): () => void;
  session(id: string): PhoneSession | undefined;
  handOff(id: string, target: string, opts?: { speak?: string }): Promise<void>;
}

export function liveKitPhone(hub: PhoneRooms, timers: VoiceTimers): LiveKitPhone {
  const media = new Map<string, LiveMedia>();
  const sessions = new Map<string, PhoneSession>();
  const holds = new Set<Promise<void>>();
  const calls = new Map<string, () => void>();
  const runtime = createLiveKitRuntime({
    timers,
    phone: true,
    rooms: {
      async deleteRoom(room) {
        await hub.server?.rooms.deleteRoom(room);
      },
    },
  });
  return {
    runtimeId: LIVEKIT_RUNTIME_ID,
    capabilities: LIVEKIT_CAPABILITIES,
    hold() {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      holds.add(held);
      return () => {
        holds.delete(held);
        release();
      };
    },
    bindMedia(id, binding) {
      if (media.has(id) || calls.has(id)) throw new Error('Duplicate phone session');
      media.set(id, binding);
    },
    session: (id) => sessions.get(id),
    async attach(input) {
      const { sessionId: id, conversation } = input;
      const binding = media.get(id);
      media.delete(id);
      const server = hub.server;
      if (!binding || !server) throw new Error('LiveKit phone service unavailable');
      const { socket } = binding;
      const room = `phone-${hub.slug}-${id}`;
      if (hub.waiting.has(room)) throw new Error('Duplicate phone room');
      const controller = new AbortController();
      const { signal } = controller;
      let link: CardeaLink | undefined;
      const stop = () => {
        if (signal.aborted) return;
        controller.abort();
        hub.waiting.delete(room);
        calls.delete(id);
        link?.close();
        if (socket.isOpen()) socket.close(1000);
      };
      calls.set(id, stop);
      socket.onClose(stop);
      const timeout = setTimeout(stop, 20000);
      try {
        const aborted = new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Phone connection ended')), { once: true });
        });
        const ready = new Promise<CardeaLink>((resolve) => {
          hub.waiting.set(room, (worker) => {
            link = worker;
            resolve(worker);
          });
        });
        if (!socket.isOpen()) stop();
        const [worker, publishCallerFrames] = await Promise.race([
          aborted,
          Promise.all([ready, phoneLeg(binding, server.caller(room), signal, stop)]),
        ]);
        signal.throwIfAborted();
        if (!worker.isOpen()) throw new Error('Voice worker left');
        runtime.bindLink(id, worker, room);
        await runtime.attach(input);
        const voice = runtime.session(id);
        if (!voice) throw new Error('Voice session ended');
        publishCallerFrames();
        if (conversation.openingLine) voice.greet(conversation.openingLine);
        let forwarding = false;
        const done = voice.done.then(async (end) => {
          // The worker closes its link after playing the last line.
          if (worker.isOpen() && !signal.aborted) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 16000);
              worker.onClose(() => {
                clearTimeout(timer);
                resolve();
              });
            });
          }
          sessions.delete(id);
          stop();
          return { ...end, handoff: forwarding ? { kind: 'forward' } : handoffFor(conversation.outcome()) };
        });
        sessions.set(id, {
          done,
          speak: voice.greet,
          forward() {
            forwarding = true;
          },
        });
      } catch (error) {
        stop();
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
    async handOff(id, _target, opts) {
      const session = sessions.get(id);
      const voice = runtime.session(id);
      if (!session || !voice) throw new Error('No live phone session');
      session.forward();
      voice.terminate('forward', opts);
    },
    terminate(id, reason, opts) {
      const result = runtime.terminate(id, reason, opts);
      calls.get(id)?.();
      return result;
    },
    async dispose() {
      while (holds.size) await Promise.all(holds);
      await runtime.dispose();
    },
  };
}
