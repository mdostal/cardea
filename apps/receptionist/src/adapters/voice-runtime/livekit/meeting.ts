// A Google Meet heard and spoken through LiveKit (s1-livekit-meetings). The bot page joins one room
// of this desk as `caller`: it publishes what the other people in the meeting say and plays the
// agent's track into the bot's microphone. The worker's job for that room comes in on the desk's
// link server and is bound here to the conversation the meeting runner hands over.
//
// Trust rules.
// - A room is named here, `meet-<slug>-<random>`, and waited for before the page joins: a worker link
//   for any other room, or a second one for this room, is closed (`PhoneRooms.accept`).
// - The page's token joins this one room only (`mintTalkToken`).
import { randomBytes } from 'node:crypto';
import type { ContactRef } from '@cardea/conversation';
import type { LiveConversation, MeetingStateSignal } from '../../../contracts/index.js';
import type { CardeaLink } from './link.js';
import type { PhoneRooms } from './phone.js';
import { createLiveKitRuntime } from './runtime.js';
import type { VoiceTimers } from './session.js';
import type { TalkJoin } from './talk-server.js';

/** How long the worker has to take the room's job once the runner hands over the conversation. */
export const MEET_LINK_WAIT_MS = 20_000;

/** How long the last line may take before the room goes anyway. */
const LAST_LINE_MS = 16_000;

/** A room name for one meeting of one receptionist. */
export function meetRoomName(slug: string): string {
  return `meet-${slug}-${randomBytes(4).toString('hex')}`;
}

/** One meeting's room: the page joins it with `join`, the runner runs its conversation through it. */
export interface LiveKitMeetingRoom {
  room: string;
  join: TalkJoin;
  attach(conversation: LiveConversation, contact: ContactRef): Promise<void>;
  /** Says a line outside a turn; with `last` the conversation ends once it was said. */
  speak(text: string, opts?: { last?: boolean }): Promise<void>;
  /** `lost` when the voice ended under a meeting that goes on (the worker or the page left the room). */
  onState(cb: (signal: MeetingStateSignal) => void): void;
  close(): Promise<void>;
}

export interface LiveKitMeetings {
  /** A room for one meeting; undefined while this desk's LiveKit pair is not running. */
  open(): Promise<LiveKitMeetingRoom | undefined>;
}

export function liveKitMeetings(hub: PhoneRooms, timers: VoiceTimers): LiveKitMeetings {
  const runtime = createLiveKitRuntime({
    timers,
    rooms: {
      async deleteRoom(room) {
        await hub.server?.rooms.deleteRoom(room);
      },
    },
  });
  return {
    async open() {
      const server = hub.server;
      if (!server?.page) return undefined;
      const room = meetRoomName(hub.slug);
      let link: CardeaLink | undefined;
      let linked: (worker: CardeaLink) => void = () => {};
      const ready = new Promise<CardeaLink>((resolve) => {
        linked = resolve;
      });
      // Waited for before the page joins: the worker's job follows the page into the room.
      hub.waiting.set(room, (worker) => {
        link = worker;
        linked(worker);
      });
      let join: TalkJoin;
      try {
        join = await server.page(room);
      } catch (error) {
        hub.waiting.delete(room);
        throw error;
      }
      let sessionId: string | undefined;
      let closed = false;
      const states = new Set<(signal: MeetingStateSignal) => void>();
      const emit = (signal: MeetingStateSignal): void => {
        for (const cb of states) cb(signal);
      };
      return {
        room,
        join,
        onState(cb) {
          states.add(cb);
        },
        async attach(conversation, contact) {
          if (closed || sessionId !== undefined) throw new Error('The meeting voice is over');
          let timer: ReturnType<typeof setTimeout> | undefined;
          const worker = await Promise.race([
            ready,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('No voice worker joined the meeting room')), MEET_LINK_WAIT_MS);
            }),
          ]).finally(() => clearTimeout(timer));
          if (closed || !worker.isOpen()) throw new Error('Voice worker left');
          const id = conversation.sessionId;
          runtime.bindLink(id, worker, room);
          // The line is said below once the session runs, as on the dial-in way.
          await runtime.attach({
            sessionId: id,
            contact,
            conversation: { ...conversation, openingLine: undefined },
            onEvent: () => {},
          });
          const session = runtime.session(id);
          if (!session) throw new Error('Voice session ended');
          sessionId = id;
          void session.done.then((end) => {
            // The engine's own end is the runner's to see; a link that went under a live meeting is not.
            if (end.by !== 'engine' && !closed) emit('lost');
          });
          if (conversation.openingLine) session.greet(conversation.openingLine);
        },
        async speak(text, opts) {
          const session = sessionId === undefined ? undefined : runtime.session(sessionId);
          if (!session || sessionId === undefined) throw new Error('Nobody in the meeting can hear this now');
          if (opts?.last) {
            session.terminate('meeting_left', { speak: text });
            await session.done;
            // The worker closes its link after playing the last line; the room goes after that.
            const worker = link;
            if (worker?.isOpen()) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, LAST_LINE_MS);
                worker.onClose(() => {
                  clearTimeout(timer);
                  resolve();
                });
              });
            }
            return;
          }
          session.greet(text);
        },
        async close() {
          if (closed) return;
          closed = true;
          hub.waiting.delete(room);
          if (sessionId !== undefined) await runtime.terminate(sessionId, 'meeting_left');
          else link?.close();
        },
      };
    },
  };
}
