// The link between Cardea and the LiveKit agent worker (s1-livekit-runtime).
// LiveKit Agents runs each room's job in its own child process, so the
// engine (which lives in the Cardea process with the host, the gate and the
// memory) cannot be called in-process. The worker job connects back over a
// loopback socket and speaks newline-delimited JSON: transcripts in, reply
// text out. The first line proves the job knows this run's random key.
//
// Trust boundary: `turn.text` and `interrupted.heard` are the caller's speech.
// They are data; the session makes them party turns.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { z } from 'zod';

const MAX_LINE = 64 * 1024;
/** How many messages a link holds before its owner binds a handler; a worker that floods it is dropped. */
const MAX_EARLY = 64;

const HelloSchema = z.strictObject({
  t: z.literal('hello'),
  key: z.string().min(1).max(256),
  room: z.string().min(1).max(128),
});

/**
 * What the worker sends: the caller's final transcript, an interruption, first audio out, either
 * side starting (`on: true`) or stopping speaking, or the caller leaving.
 */
export const WorkerMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('turn'), id: z.number().int().nonnegative(), text: z.string().max(8_000) }),
  z.strictObject({ t: z.literal('interrupted'), heard: z.string().max(8_000) }),
  z.strictObject({ t: z.literal('first_audio'), atMs: z.number().nonnegative() }),
  z.strictObject({ t: z.literal('speaking'), who: z.enum(['agent', 'caller']), on: z.boolean() }),
  z.strictObject({ t: z.literal('left') }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessageSchema>;

/**
 * The `speaking` message for one change of the worker's agent or user state, or nothing when the
 * change neither starts nor stops speech. The states are the framework's (`speaking` is the only
 * one that matters here), so this follows what was heard and played, not the reply's text.
 */
export function speechChange(
  who: 'agent' | 'caller',
  oldState: string,
  newState: string,
): Extract<WorkerMessage, { t: 'speaking' }> | undefined {
  if (oldState === newState) return undefined;
  if (newState === 'speaking') return { t: 'speaking', who, on: true };
  if (oldState === 'speaking') return { t: 'speaking', who, on: false };
  return undefined;
}

/** What Cardea sends: reply text for a turn, the turn's end, a line to say unprompted, or hang up. */
const RoomVoiceSchema = z.strictObject({
  t: z.literal('voice'),
  voice: z.string().min(1).max(100),
  model: z.string().min(1).max(100).optional(),
});
export type RoomVoice = Omit<z.infer<typeof RoomVoiceSchema>, 't'>;

export type CardeaMessage =
  | z.infer<typeof RoomVoiceSchema>
  | { t: 'chunk'; id: number; text: string }
  | { t: 'turn_done'; id: number }
  | { t: 'say'; text: string }
  | { t: 'hangup' };

const CardeaMessageSchema = z.discriminatedUnion('t', [
  RoomVoiceSchema,
  z.strictObject({ t: z.literal('chunk'), id: z.number().int().nonnegative(), text: z.string() }),
  z.strictObject({ t: z.literal('turn_done'), id: z.number().int().nonnegative() }),
  z.strictObject({ t: z.literal('say'), text: z.string() }),
  z.strictObject({ t: z.literal('hangup') }),
]);

/** One end of the link; the runtime gets the Cardea end, the worker the other. */
export interface VoiceLink<In, Out> {
  onMessage(cb: (message: In) => void): void;
  onClose(cb: () => void): void;
  send(message: Out): void;
  /** Ends the link after what was sent has been written. */
  close(): void;
  isOpen(): boolean;
}

export type CardeaLink = VoiceLink<WorkerMessage, CardeaMessage>;
export type WorkerLink = VoiceLink<CardeaMessage, WorkerMessage>;

/** Splits a stream into lines and drops the connection on a line longer than `MAX_LINE`. */
function lineReader(socket: Socket, onLine: (line: string) => void): void {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (data: string) => {
    buffer += data;
    let at = buffer.indexOf('\n');
    while (at >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim() !== '') onLine(line);
      at = buffer.indexOf('\n');
    }
    if (buffer.length > MAX_LINE) socket.destroy();
  });
}

function socketLink<In, Out>(socket: Socket, parse: (value: unknown) => In | undefined): VoiceLink<In, Out> {
  const messageHandlers: Array<(message: In) => void> = [];
  const closeHandlers: Array<() => void> = [];
  // Messages that arrive before the first handler is bound (the owner may bind after an await) wait here.
  const early: In[] = [];
  let open = true;
  lineReader(socket, (line) => {
    if (!open) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    const message = parse(value);
    if (message === undefined) return;
    if (messageHandlers.length === 0) {
      if (early.length >= MAX_EARLY) socket.destroy();
      else early.push(message);
      return;
    }
    for (const cb of messageHandlers) cb(message);
  });
  const shut = (): void => {
    if (!open) return;
    open = false;
    for (const cb of closeHandlers) cb();
  };
  socket.on('close', shut);
  socket.on('error', () => socket.destroy());
  return {
    onMessage: (cb) => {
      messageHandlers.push(cb);
      for (const message of early.splice(0)) cb(message);
    },
    onClose: (cb) => {
      // A link that closed before its owner bound still tells it.
      if (!open) queueMicrotask(cb);
      else closeHandlers.push(cb);
    },
    send(message) {
      if (open && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
    },
    close() {
      if (open) socket.end();
    },
    isOpen: () => open,
  };
}

function sameKey(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface LinkServer {
  /** The loopback port the worker connects to. */
  readonly port: number;
  /** The key the worker must present; passed to it in its environment, never logged. */
  readonly key: string;
  close(): Promise<void>;
}

export interface LinkServerOptions {
  /** A worker job that proved the key, for the room it joined. */
  onLink(link: CardeaLink, room: string): void;
  /** How long a connection may take to say hello. */
  helloTimeoutMs?: number;
  /** The loopback port to listen on (CARDEA_VOICE_LINK_PORT, PANT-3634); a free one when absent. */
  port?: number;
}

/** Listens on 127.0.0.1, on `port` or a free one; anything that does not open with the right hello is dropped. */
export async function createLinkServer(opts: LinkServerOptions): Promise<LinkServer> {
  const key = randomBytes(24).toString('base64url');
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const timer = setTimeout(() => socket.destroy(), opts.helloTimeoutMs ?? 5_000);
    let buffer = '';
    const onData = (data: Buffer): void => {
      buffer += data.toString('utf8');
      const at = buffer.indexOf('\n');
      if (at < 0) {
        if (buffer.length > MAX_LINE) socket.destroy();
        return;
      }
      socket.off('data', onData);
      clearTimeout(timer);
      const rest = buffer.slice(at + 1);
      let hello: z.infer<typeof HelloSchema> | undefined;
      try {
        const parsed = HelloSchema.safeParse(JSON.parse(buffer.slice(0, at)));
        hello = parsed.success ? parsed.data : undefined;
      } catch {
        hello = undefined;
      }
      if (!hello || !sameKey(hello.key, key)) {
        socket.destroy();
        return;
      }
      const link = socketLink<WorkerMessage, CardeaMessage>(socket, (value) => {
        const parsed = WorkerMessageSchema.safeParse(value);
        return parsed.success ? parsed.data : undefined;
      });
      opts.onLink(link, hello.room);
      // Lines that came with the hello are delivered after the handler is bound.
      if (rest !== '') socket.emit('data', rest);
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the voice link did not get a port');
  return {
    port: address.port,
    key,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** The worker's side: connects to the loopback link and says hello for its room. */
export function connectLink(opts: { port: number; key: string; room: string }): Promise<WorkerLink> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: opts.port }, () => {
      socket.off('error', reject);
      socket.write(`${JSON.stringify({ t: 'hello', key: opts.key, room: opts.room })}\n`);
      resolve(
        socketLink<CardeaMessage, WorkerMessage>(socket, (value) => {
          const parsed = CardeaMessageSchema.safeParse(value);
          return parsed.success ? parsed.data : undefined;
        }),
      );
    });
    socket.once('error', reject);
  });
}
