// Live media (s20-camera-mirror, s20-voice-listen): the latest picture of the character as a meeting
// sees it, and its voice as it speaks, kept for the operator's live view and for nothing else.
//
// Trust rules: a picture is live only. This module holds the latest frame of each conversation in
// memory, replaces it with the next, and drops it when the conversation ends or its seat closes. It
// writes nothing to disk, publishes no picture on the bus (`media.available` says only whether there
// is one), and logs nothing about a frame. The frame type lives here so that no other part reaches
// it by accident: the engine package and the model adapters never import this module, which
// `test/boundary/live-media-imports.test.ts` proves. The only reader is the operator listener's
// camera route (`http/live-media.ts`), behind the token and `read_sensitive`.
//
// The voice is relayed, never kept: each chunk of the page's recorder (Opus in WebM) goes to the
// listeners there are at that moment and is then dropped. A listener who comes in late needs the
// recording's header and the cluster in progress to decode at all, so only those are held, in memory,
// up to `VOICE_BACKLOG_MAX_BYTES`, and dropped with the conversation. The voice route of the same
// file is the only listener.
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

/** The voice route's type: what the meeting page's recorder makes. */
export const VOICE_CONTENT_TYPE = 'audio/webm;codecs=opus';
/** A 500 ms chunk of Opus is a few kilobytes; anything larger than this is not a voice chunk. */
export const VOICE_CHUNK_MAX_BYTES = 128 * 1024;
/** The most a late listener is given before live chunks: the header and the cluster in progress. */
export const VOICE_BACKLOG_MAX_BYTES = 1024 * 1024;
/** WebM's Cluster element: a decoder can start at one, after the header. */
const CLUSTER_ID = [0x1f, 0x43, 0xb6, 0x75] as const;
/** Every WebM file starts with the EBML magic. */
const EBML_ID = [0x1a, 0x45, 0xdf, 0xa3] as const;

/** One picture of the character as it is on camera now. Only this module and the camera route hold one. */
export interface CameraFrame {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** When it arrived, as the clock gives it. */
  readonly at: number;
}

/** What a meeting seat feeds: copies of its camera, until it closes. */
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

/** What a meeting seat feeds: chunks of the character's outgoing voice, until it closes. */
export interface VoiceSeat {
  /** Hands over a chunk; refused (false) when no conversation is live on the seat or it is too large. */
  chunk(bytes: Uint8Array): boolean;
  /** The seat has no voice any more: its conversation's listeners are ended. */
  close(): void;
}

/** One listener of a conversation's voice: chunks as they come, then the end. */
export interface VoiceListener {
  chunk(bytes: Uint8Array): void;
  end(): void;
}

export interface LiveMedia {
  /**
   * A seat of receptionist `scopeId` that draws the camera of the conversations of channel `channelId`.
   * With `room`, set only when that receptionist's `meetings.room_picture` is `ask`, it takes room pictures too.
   */
  openSeat(scopeId: string, channelId: string, options?: { room?: boolean }): CameraSeat;
  /** A seat of receptionist `scopeId` that relays the voice of the conversations of channel `channelId`. */
  openVoice(scopeId: string, channelId: string): VoiceSeat;
  /** The latest frame of a live conversation and its receptionist; undefined when there is none. */
  camera(sessionId: string): { scopeId: string; frame: CameraFrame } | undefined;
  /** The latest room picture of a live conversation and its receptionist; undefined when there is none. */
  room(sessionId: string): { scopeId: string; frame: CameraFrame } | undefined;
  /**
   * The voice of a live conversation and its receptionist; undefined when it has none. `listen` starts
   * relaying (header first, then whole clusters) and returns the function that stops it.
   */
  voice(sessionId: string): { scopeId: string; listen(to: VoiceListener): () => void } | undefined;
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

/**
 * Where the last WebM cluster id in `bytes` starts, counted from the start of `bytes`; negative when it
 * starts in `before` (the last bytes of the chunk before), undefined when there is none.
 */
function clusterAt(bytes: Uint8Array, before: Uint8Array): number | undefined {
  let found: number | undefined;
  const total = before.length + bytes.length;
  const at = (i: number) => (i < before.length ? before[i] : bytes[i - before.length]);
  for (let i = 0; i + CLUSTER_ID.length <= total; i++) {
    if (CLUSTER_ID.every((byte, k) => at(i + k) === byte)) found = i - before.length;
  }
  return found;
}

interface Seat {
  readonly kind: 'camera' | 'voice';
  readonly scopeId: string;
  readonly channelId: string;
  sessionId?: string;
  frame?: CameraFrame;
  last?: number;
  /** Whether a camera seat takes room pictures at all. */
  readonly takesRoom?: boolean;
  roomFrame?: CameraFrame;
  roomLast?: number;
  voice?: VoiceRelay;
}

/** One voice seat's relay: the header, the cluster in progress, and who listens. Memory only. */
interface VoiceRelay {
  /** The recording's header, up to its first cluster; it holds no sound. */
  head?: Uint8Array;
  /** Bytes before the header was complete. */
  start: Uint8Array[];
  /** The cluster in progress, for a listener who comes in now; undefined while it is too long to hold. */
  cluster?: Uint8Array[];
  clusterBytes: number;
  /** The last three bytes seen, for a cluster id cut across two chunks. */
  tail: Uint8Array;
  /** Listeners, and whether they have had the header and a cluster start yet. */
  readonly listeners: Map<VoiceListener, boolean>;
}

const concat = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
};

function newRelay(): VoiceRelay {
  return { start: [], clusterBytes: 0, tail: new Uint8Array(0), listeners: new Map() };
}

/** Relays one chunk: to listeners in step, to waiting ones from the next cluster on; keeps that cluster. */
function relay(voice: VoiceRelay, bytes: Uint8Array): void {
  if (voice.head === undefined) {
    voice.start.push(bytes);
    const all = concat(voice.start);
    if (!EBML_ID.every((byte, k) => all.length <= k || all[k] === byte)) {
      // Not the start of a recording: wait for one.
      voice.start = [];
      return;
    }
    const at = clusterAt(all, new Uint8Array(0));
    if (at === undefined) {
      // A header is a few hundred bytes; a stream without a cluster this long is not one.
      if (all.byteLength > VOICE_CHUNK_MAX_BYTES) voice.start = [];
      return;
    }
    voice.start = [];
    voice.head = all.slice(0, at);
    voice.tail = all.slice(Math.max(0, all.byteLength - 3));
    bytes = all.slice(at);
    voice.cluster = [bytes];
    voice.clusterBytes = bytes.byteLength;
    for (const [listener, synced] of voice.listeners) {
      if (!synced) listener.chunk(voice.head);
      voice.listeners.set(listener, true);
      listener.chunk(bytes);
    }
    return;
  }
  const at = clusterAt(bytes, voice.tail);
  const before = voice.tail;
  voice.tail = concat([before, bytes]).slice(-3);
  for (const [listener, synced] of voice.listeners) if (synced) listener.chunk(bytes);
  if (at !== undefined) {
    // A new cluster starts here (or in the last bytes of the chunk before): late listeners start with it.
    const from = at >= 0 ? bytes.slice(at) : concat([before.slice(before.length + at), bytes]);
    voice.cluster = [from];
    voice.clusterBytes = from.byteLength;
    for (const [listener, synced] of voice.listeners) {
      if (synced) continue;
      voice.listeners.set(listener, true);
      listener.chunk(voice.head);
      listener.chunk(from);
    }
    return;
  }
  if (voice.cluster === undefined) return;
  voice.clusterBytes += bytes.byteLength;
  if (voice.clusterBytes > VOICE_BACKLOG_MAX_BYTES) {
    // Too long to hold: a listener who comes in now waits for the next cluster.
    voice.cluster = undefined;
    voice.clusterBytes = 0;
  } else {
    voice.cluster.push(bytes);
  }
}

/** Ends every listener and drops the sound; the header (no sound) stays with the seat. */
function endListeners(voice: VoiceRelay): void {
  const listeners = [...voice.listeners.keys()];
  voice.listeners.clear();
  voice.cluster = undefined;
  voice.clusterBytes = 0;
  for (const listener of listeners) listener.end();
}

/**
 * Follows the bus: a conversation that starts on a channel with an open seat of the same receptionist
 * gets that seat's frames and voice, and every conversation says whether it has a camera and a voice
 * (`media.available`) when that changes.
 */
export function createLiveMedia(deps: { bus: ConversationEventBus; clock: Clock }): LiveMedia {
  const { bus, clock } = deps;
  const seats = new Set<Seat>();
  /** Live conversations, as `session.started` named them, until `session.ended`. */
  const live = new Map<string, SessionRef>();
  /** What each conversation was last told, so a change is said once. */
  const told = new Map<string, string>();

  const has = (sessionId: string, kind: Seat['kind']) =>
    [...seats].some((seat) => seat.kind === kind && seat.sessionId === sessionId);
  const say = (sessionId: string) => {
    // After the event in hand has reached every listener, so `media.available` follows `session.started`.
    queueMicrotask(() => {
      const ref = bus.session(sessionId);
      if (ref === undefined || !live.has(sessionId)) return;
      const room = [...seats].some((seat) => seat.takesRoom === true && seat.sessionId === sessionId);
      const data = { camera: has(sessionId, 'camera'), room, voice: has(sessionId, 'voice') };
      const key = JSON.stringify(data);
      if (told.get(sessionId) === key) return;
      told.set(sessionId, key);
      emitSafely(bus, { ...ref, type: 'media.available', data });
    });
  };
  const freeSeatFor = (ref: SessionRef, kind: Seat['kind']) =>
    [...seats].find(
      (seat) =>
        seat.kind === kind &&
        seat.sessionId === undefined &&
        seat.scopeId === ref.scopeId &&
        seat.channelId === ref.channel.id,
    );
  /** Ends a seat's part in its conversation: its frame is dropped and its listeners are ended. */
  const release = (seat: Seat) => {
    delete seat.sessionId;
    delete seat.frame;
    delete seat.roomFrame;
    if (seat.voice) endListeners(seat.voice);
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
      for (const kind of ['camera', 'voice'] as const) {
        const seat = freeSeatFor(ref, kind);
        if (seat !== undefined) seat.sessionId = event.sessionId;
      }
      say(event.sessionId);
    } else if (event.type === 'session.ended') {
      live.delete(event.sessionId);
      told.delete(event.sessionId);
      for (const seat of seats) if (seat.sessionId === event.sessionId) release(seat);
    }
  });

  const open = (kind: Seat['kind'], scopeId: string, channelId: string, takesRoom = false): Seat => {
    const seat: Seat = { kind, scopeId, channelId, takesRoom, ...(kind === 'voice' ? { voice: newRelay() } : {}) };
    // A conversation of that channel may already be live: a meeting starts before its camera does.
    const waiting = [...live.values()].findLast(
      (ref) => ref.scopeId === scopeId && ref.channel.id === channelId && !has(ref.sessionId, kind),
    );
    if (waiting !== undefined) seat.sessionId = waiting.sessionId;
    seats.add(seat);
    if (seat.sessionId !== undefined) say(seat.sessionId);
    return seat;
  };
  const close = (seat: Seat) => {
    if (!seats.delete(seat)) return;
    const sessionId = seat.sessionId;
    release(seat);
    if (sessionId !== undefined) say(sessionId);
  };

  return {
    openSeat(scopeId, channelId, options) {
      const takesRoom = options?.room === true;
      const seat = open('camera', scopeId, channelId, takesRoom);
      return {
        takesRoom,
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
        close: () => close(seat),
      };
    },
    openVoice(scopeId, channelId) {
      const seat = open('voice', scopeId, channelId);
      return {
        chunk(bytes) {
          const voice = seat.voice;
          if (!seats.has(seat) || voice === undefined || bytes.byteLength > VOICE_CHUNK_MAX_BYTES) return false;
          // The recording runs for the whole meeting: its header and cluster starts are read even with no
          // conversation, but sound is held for a live conversation only.
          relay(voice, Uint8Array.from(bytes));
          if (seat.sessionId === undefined) {
            voice.cluster = undefined;
            voice.clusterBytes = 0;
            return false;
          }
          return true;
        },
        close: () => close(seat),
      };
    },
    camera(sessionId) {
      return latest(sessionId, (seat) => seat.frame);
    },
    room(sessionId) {
      return latest(sessionId, (seat) => (seat.takesRoom ? seat.roomFrame : undefined));
    },
    voice(sessionId) {
      const seat = [...seats].find((one) => one.kind === 'voice' && one.sessionId === sessionId);
      const voice = seat?.voice;
      if (seat === undefined || voice === undefined) return undefined;
      return {
        scopeId: seat.scopeId,
        listen(to) {
          if (!seats.has(seat) || seat.sessionId !== sessionId) {
            to.end();
            return () => {};
          }
          const ready = voice.head !== undefined && voice.cluster !== undefined;
          voice.listeners.set(to, ready);
          if (ready && voice.head && voice.cluster) {
            to.chunk(voice.head);
            for (const part of voice.cluster) to.chunk(part);
          }
          return () => {
            voice.listeners.delete(to);
          };
        },
      };
    },
    dispose() {
      unsubscribe();
      for (const seat of seats) release(seat);
      seats.clear();
      live.clear();
      told.clear();
    },
  };
}
