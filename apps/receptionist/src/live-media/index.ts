// Live media (s20-camera-mirror): the latest picture of the character as a meeting sees it, kept for
// the operator's live view and for nothing else.
//
// Trust rules: a picture is live only. This module holds the latest frame of each conversation in
// memory, replaces it with the next, and drops it when the conversation ends or its seat closes. It
// writes nothing to disk, publishes no picture on the bus (`media.available` says only whether there
// is one), and logs nothing about a frame. The frame type lives here so that no other part reaches
// it by accident: the engine package and the model adapters never import this module, which
// `test/boundary/live-media-imports.test.ts` proves. The only reader is the operator listener's
// camera route (`http/live-media.ts`), behind the token and `read_sensitive`.
//
// The room picture (s20-room-picture) follows the same rules. The page draws it only from the tiles it
// may show (`adapters/channel/meet-browser/room-picture.ts`); a seat takes room pictures only when its
// receptionist's `meetings.room_picture` is `ask`, and the room route is their only reader.
import type { Clock } from '@cardea/conversation';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import type { SessionRef } from '../events/types.js';

/** The largest picture the camera copy may be: a quarter of the 1280x720 meeting camera. */
export const CAMERA_COPY_WIDTH = 320;
export const CAMERA_COPY_HEIGHT = 180;
/** At most this many copies a second reach the module; faster ones are dropped. */
export const CAMERA_COPY_FPS = 2;
/** A 320x180 JPEG is a few kilobytes; anything larger than this is not a camera copy. */
export const CAMERA_COPY_MAX_BYTES = 64 * 1024;
/** Copies closer together than this are dropped: 2 fps with room for timer jitter. */
const MIN_GAP_MS = Math.floor(1000 / CAMERA_COPY_FPS) - 100;

/** The largest room picture: the meeting as a 640x360 grid of tiles and grey cards. */
export const ROOM_PICTURE_WIDTH = 640;
export const ROOM_PICTURE_HEIGHT = 360;
/** At most one room picture a second reaches the module; faster ones are dropped. */
export const ROOM_PICTURE_FPS = 1;
/** A 640x360 JPEG at the page's quality is well under this; anything larger is not a room picture. */
export const ROOM_PICTURE_MAX_BYTES = 192 * 1024;
const ROOM_MIN_GAP_MS = Math.floor(1000 / ROOM_PICTURE_FPS) - 100;

/** One picture of the character as it is on camera now. Only this module and the camera route hold one. */
export interface CameraFrame {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** When it arrived, as the clock gives it. */
  readonly at: number;
}

/** What a meeting seat feeds: copies of its camera, and pictures of its room when it may, until it closes. */
export interface CameraSeat {
  /** Hands over a copy; refused (false) when it is not a small JPEG or comes too soon after the last. */
  frame(jpeg: Uint8Array): boolean;
  /** Hands over a room picture; refused (false) when the seat takes none, or like a copy. */
  room(jpeg: Uint8Array): boolean;
  /** The seat was opened with `room`: the page should compose room pictures for it. */
  readonly takesRoom: boolean;
  /** The seat has no camera any more: its conversation's frame is dropped. */
  close(): void;
}

export interface LiveMedia {
  /**
   * A seat of receptionist `scopeId` that draws the camera of the conversations of channel `channelId`.
   * With `room`, set only when that receptionist's `meetings.room_picture` is `ask`, it takes room pictures too.
   */
  openSeat(scopeId: string, channelId: string, options?: { room?: boolean }): CameraSeat;
  /** The latest frame of a live conversation and its receptionist; undefined when there is none. */
  camera(sessionId: string): { scopeId: string; frame: CameraFrame } | undefined;
  /** The latest room picture of a live conversation and its receptionist; undefined when there is none. */
  room(sessionId: string): { scopeId: string; frame: CameraFrame } | undefined;
  /** Stops following the bus and drops every frame. */
  dispose(): void;
}

/** Width and height of a baseline or progressive JPEG, from its start-of-frame marker. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return undefined;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    // Fill bytes and markers without a length.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    if (length < 2) return undefined;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (at + 9 > bytes.length) return undefined;
      const height = ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0);
      const width = ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    at += 2 + length;
  }
  return undefined;
}

interface Seat {
  readonly scopeId: string;
  readonly channelId: string;
  sessionId?: string;
  frame?: CameraFrame;
  last?: number;
  /** Whether it takes room pictures at all. */
  readonly takesRoom: boolean;
  roomFrame?: CameraFrame;
  roomLast?: number;
}

/**
 * Follows the bus: a conversation that starts on a channel with an open seat of the same receptionist
 * gets that seat's frames, and every conversation says once whether it has a camera (`media.available`).
 */
export function createLiveMedia(deps: { bus: ConversationEventBus; clock: Clock }): LiveMedia {
  const { bus, clock } = deps;
  const seats = new Set<Seat>();
  /** Live conversations, as `session.started` named them, until `session.ended`. */
  const live = new Map<string, SessionRef>();
  /** The last `camera` and `room` each conversation was told, so a change is said once. */
  const told = new Map<string, string>();

  const say = (sessionId: string) => {
    // After the event in hand has reached every listener, so `media.available` follows `session.started`.
    queueMicrotask(() => {
      const ref = bus.session(sessionId);
      if (ref === undefined || !live.has(sessionId)) return;
      const seated = [...seats].filter((seat) => seat.sessionId === sessionId);
      const camera = seated.length > 0;
      const room = seated.some((seat) => seat.takesRoom);
      const now = `${camera} ${room}`;
      if (told.get(sessionId) === now) return;
      told.set(sessionId, now);
      emitSafely(bus, { ...ref, type: 'media.available', data: { camera, room, voice: false } });
    });
  };
  const freeSeatFor = (ref: SessionRef) =>
    [...seats].find(
      (seat) => seat.sessionId === undefined && seat.scopeId === ref.scopeId && seat.channelId === ref.channel.id,
    );

  const forget = (seat: Seat) => {
    delete seat.sessionId;
    delete seat.frame;
    delete seat.roomFrame;
  };
  /** A JPEG no larger than `width` by `height`, or undefined. */
  const picture = (jpeg: Uint8Array, maxBytes: number, width: number, height: number) => {
    if (jpeg.byteLength > maxBytes) return undefined;
    const size = jpegSize(jpeg);
    return size === undefined || size.width > width || size.height > height ? undefined : size;
  };
  const latest = (sessionId: string, of: (seat: Seat) => CameraFrame | undefined) => {
    for (const seat of seats) {
      const frame = of(seat);
      if (seat.sessionId === sessionId && frame !== undefined) return { scopeId: seat.scopeId, frame };
    }
    return undefined;
  };

  const unsubscribe = bus.subscribeAll((event) => {
    if (event.type === 'session.started') {
      const ref = { scopeId: event.scopeId, sessionId: event.sessionId, channel: event.channel };
      live.set(event.sessionId, ref);
      const seat = freeSeatFor(ref);
      if (seat !== undefined) seat.sessionId = event.sessionId;
      say(event.sessionId);
    } else if (event.type === 'session.ended') {
      live.delete(event.sessionId);
      told.delete(event.sessionId);
      for (const seat of seats) {
        if (seat.sessionId !== event.sessionId) continue;
        forget(seat);
      }
    }
  });

  return {
    openSeat(scopeId, channelId, options) {
      const seat: Seat = { scopeId, channelId, takesRoom: options?.room === true };
      // A conversation of that channel may already be live: a meeting starts before its camera does.
      const waiting = [...live.values()].findLast(
        (ref) =>
          ref.scopeId === scopeId &&
          ref.channel.id === channelId &&
          ![...seats].some((other) => other.sessionId === ref.sessionId),
      );
      if (waiting !== undefined) seat.sessionId = waiting.sessionId;
      seats.add(seat);
      if (seat.sessionId !== undefined) say(seat.sessionId);
      return {
        takesRoom: seat.takesRoom,
        frame(jpeg) {
          if (!seats.has(seat) || seat.sessionId === undefined) return false;
          const now = clock.now();
          if (seat.last !== undefined && now - seat.last < MIN_GAP_MS) return false;
          const size = picture(jpeg, CAMERA_COPY_MAX_BYTES, CAMERA_COPY_WIDTH, CAMERA_COPY_HEIGHT);
          if (size === undefined) return false;
          seat.last = now;
          seat.frame = { jpeg: Uint8Array.from(jpeg), ...size, at: now };
          return true;
        },
        room(jpeg) {
          if (!seat.takesRoom || !seats.has(seat) || seat.sessionId === undefined) return false;
          const now = clock.now();
          if (seat.roomLast !== undefined && now - seat.roomLast < ROOM_MIN_GAP_MS) return false;
          const size = picture(jpeg, ROOM_PICTURE_MAX_BYTES, ROOM_PICTURE_WIDTH, ROOM_PICTURE_HEIGHT);
          if (size === undefined) return false;
          seat.roomLast = now;
          seat.roomFrame = { jpeg: Uint8Array.from(jpeg), ...size, at: now };
          return true;
        },
        close() {
          if (!seats.delete(seat)) return;
          const sessionId = seat.sessionId;
          forget(seat);
          if (sessionId !== undefined) say(sessionId);
        },
      };
    },
    camera(sessionId) {
      return latest(sessionId, (seat) => seat.frame);
    },
    room(sessionId) {
      return latest(sessionId, (seat) => (seat.takesRoom ? seat.roomFrame : undefined));
    },
    dispose() {
      unsubscribe();
      for (const seat of seats) forget(seat);
      seats.clear();
      live.clear();
      told.clear();
    },
  };
}
