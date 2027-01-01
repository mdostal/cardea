// `GET /api/v1/ui/voice` (PANT-3415, D110): the Talk page's voice, in the same tab. The browser
// sends the operator's microphone as 16 kHz mono PCM over one WebSocket on the operator listener,
// and the route plays it into a new `talk-` room on the receptionist's own local voice pair; the
// assistant's audio comes back the same way. Going through the listener, not straight to the
// loopback LiveKit server, is what lets a phone on the https address talk too.
//
// Trust rules: a browser cannot put a header on a WebSocket, so the route is open to the bearer
// check and checks for itself. The upgrade must come from a page of this listener (same origin);
// the first message carries the signed-in browser session's token, never the address, and only a
// `ui` session with the write scope for that receptionist starts one. An API token, the operator
// token and MCP cannot. One conversation per socket and one per browser session; nothing the
// browser sent is logged or repeated.

import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { TalkLeg } from '../../adapters/voice-runtime/livekit/phone.js';
import { triedAssistantInput, triedAssistantOf } from '../../assistants/tried.js';
import type { TriedAssistant } from '../../contracts/channel.js';
import { type ConversationEventBus, emitSafely } from '../../events/index.js';
import { INTAKE_NAME } from '../../intake/store.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import { replyDelay } from './reply-delay.js';

export const VOICE_ROUTE = '/api/v1/ui/voice';

/** The longest the first message may take, and a voice conversation may last. */
export const VOICE_HELLO_MS = 5000;
export const VOICE_MAX_MS = 30 * 60_000;
/** How often the token of an open voice socket is looked up again, so a revoked device ends promptly. */
export const VOICE_RECHECK_MS = 1_000;
/** How long the worker may take to pick up the room. */
export const VOICE_PICKUP_MS = 20_000;
/** One microphone message: at most 200 ms of 16 kHz PCM16. */
export const VOICE_FRAME_BYTES = 6400;
/** Microphone audio waiting to be played into the room: two seconds. */
const QUEUE_BYTES = 64_000;
/** Assistant audio the socket may hold unsent before frames are dropped: about a second. */
const SEND_BUFFER_BYTES = 32_000;

/** What the browser is told, as `{ t }` text messages; binary messages are audio both ways. */
export type VoiceNotice =
  | { t: 'session'; id: string }
  | { t: 'ended'; reason?: 'timeout' }
  | { t: 'refused' }
  | { t: 'busy' }
  | { t: 'unavailable' };

export interface VoiceSession {
  id: string;
  scopes: readonly string[];
  receptionists: readonly string[];
}

export interface VoiceLegOptions {
  /** The setup interview to hold in place of a call (PANT-3461). */
  interview?: string;
  /** Answers as this assistant, as the Customize page has it and not saved (PANT-3532). */
  trying?: TriedAssistant;
}

export interface VoiceRouteDeps {
  bus?: ConversationEventBus;
  policy: OriginPolicy;
  /** The browser session a token belongs to; undefined for anything else. */
  readSession(presented: string): Promise<VoiceSession | undefined>;
  /** A new voice leg for the receptionist: while its voice runs, and in the voice of an unsaved assistant if named. */
  leg(slug: string, opts: VoiceLegOptions): TalkLeg | undefined | Promise<TalkLeg | undefined>;
  /** Test seams. */
  limits?: { helloMs?: number; maxMs?: number; pickupMs?: number; recheckMs?: number };
}

const SLUG = /^[a-z0-9-]{1,32}$/;

interface Hello {
  token: string;
  receptionist: string;
  /** The setup interview to hold in place of a call (PANT-3461). */
  interview?: string;
  trying?: TriedAssistant;
}

function parseHello(data: unknown): Hello | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { t, token, receptionist, interview, trying: tried } = data as Record<string, unknown>;
  if (t !== 'start' || typeof token !== 'string' || typeof receptionist !== 'string') return undefined;
  if (token.length === 0 || token.length > 512 || !SLUG.test(receptionist)) return undefined;
  const parsed = tried === undefined ? undefined : triedAssistantInput.safeParse(tried);
  if (parsed?.success === false) return undefined;
  const trying = parsed === undefined ? {} : { trying: triedAssistantOf(parsed.data) };
  if (interview === undefined) return { token, receptionist, ...trying };
  if (typeof interview !== 'string' || !INTAKE_NAME.test(interview)) return undefined;
  return { token, receptionist, interview, ...trying };
}

export function registerVoiceRoute(app: FastifyInstance, deps: VoiceRouteDeps): void {
  const helloMs = deps.limits?.helloMs ?? VOICE_HELLO_MS;
  const maxMs = deps.limits?.maxMs ?? VOICE_MAX_MS;
  const pickupMs = deps.limits?.pickupMs ?? VOICE_PICKUP_MS;
  const recheckMs = deps.limits?.recheckMs ?? VOICE_RECHECK_MS;
  /** Browser sessions with a voice conversation now. */
  const talking = new Set<string>();
  const sockets = new Set<WebSocket>();
  app.addHook('onClose', async () => {
    for (const socket of sockets) socket.terminate();
  });

  void app.register(websocket, {
    options: { maxPayload: VOICE_FRAME_BYTES },
    errorHandler: (_error, socket) => socket.terminate(),
  });

  void app.register(async (routes) => {
    routes.route({
      method: 'GET',
      url: VOICE_ROUTE,
      // Before the handshake: a refusal here is a plain HTTP answer and no socket opens.
      preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
        reply.header('cache-control', 'no-store');
        if ((request as { ws?: boolean }).ws !== true) return reply.code(404).send({ error: 'not_found' });
        if (!isSameOrigin(request, deps.policy)) return reply.code(403).send({ error: 'forbidden' });
        return undefined;
      },
      handler: (_request, reply) => reply.code(404).send({ error: 'not_found' }),
      wsHandler: (socket) => serve(socket),
    });
  });

  function serve(socket: WebSocket): void {
    sockets.add(socket);
    const controller = new AbortController();
    const { signal } = controller;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let recheck: ReturnType<typeof setInterval> | undefined;
    let timing: ReturnType<typeof replyDelay> | undefined;
    let leg: TalkLeg | undefined;
    let sessionId: string | undefined;
    const notify = (notice: VoiceNotice) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(notice));
    };
    const stop = (notice?: VoiceNotice, code = 1000) => {
      if (signal.aborted) return;
      controller.abort();
      for (const timer of timers) clearTimeout(timer);
      if (recheck !== undefined) {
        clearInterval(recheck);
        recheck = undefined;
      }
      leg?.cancel();
      if (sessionId !== undefined) talking.delete(sessionId);
      if (notice) notify(notice);
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(code);
      sockets.delete(socket);
    };
    socket.on('close', () => stop());
    socket.on('error', () => stop());
    timers.push(setTimeout(() => stop({ t: 'refused' }, 1008), helloMs));

    // Microphone audio, bounded, played into the room once it is joined.
    const queued: Int16Array[] = [];
    let bytes = 0;
    let publish: ((pcm: Int16Array) => Promise<void>) | undefined;
    let writing = false;
    const pump = async () => {
      if (writing || !publish) return;
      writing = true;
      try {
        while (!signal.aborted && queued.length) {
          const frame = queued.shift();
          if (!frame) break;
          bytes -= frame.byteLength;
          await publish(frame);
        }
      } catch {
        stop({ t: 'ended' });
      } finally {
        writing = false;
      }
    };

    let started = false;
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (signal.aborted) return;
      if (isBinary) {
        // Audio before the start, or not whole 16-bit samples, ends the socket.
        if (!started || data.byteLength === 0 || data.byteLength % 2 !== 0) return stop(undefined, 1008);
        if (bytes + data.byteLength > QUEUE_BYTES) return;
        const pcm = new Int16Array(data.byteLength / 2);
        Buffer.from(pcm.buffer).set(data);
        timing?.input(pcm);
        queued.push(pcm);
        bytes += data.byteLength;
        void pump();
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return stop(undefined, 1008);
      }
      if (started) {
        if ((message as { t?: unknown })?.t === 'end') stop({ t: 'ended' });
        return;
      }
      started = true;
      void begin(message).catch(() => stop({ t: 'ended' }));
    });

    async function begin(message: unknown) {
      const hello = parseHello(message);
      const session = hello && (await deps.readSession(hello.token).catch(() => undefined));
      if (signal.aborted) return;
      if (!hello || !session?.scopes.includes('write') || !session.receptionists.includes(hello.receptionist)) {
        return stop({ t: 'refused' }, 1008);
      }
      if (talking.has(session.id)) return stop({ t: 'busy' }, 1008);
      sessionId = session.id;
      talking.add(session.id);
      recheck = setInterval(() => {
        void deps
          .readSession(hello.token)
          .catch(() => undefined)
          .then((current) => {
            if (signal.aborted) return;
            if (
              !current ||
              current.id !== session.id ||
              !current.scopes.includes('write') ||
              !current.receptionists.includes(hello.receptionist)
            ) {
              stop({ t: 'refused' }, 1008);
            }
          });
      }, recheckMs);
      recheck.unref();
      const opened = await deps.leg(hello.receptionist, {
        ...(hello.interview === undefined ? {} : { interview: hello.interview }),
        ...(hello.trying === undefined ? {} : { trying: hello.trying }),
      });
      // The page may have gone while the voice was being chosen.
      if (signal.aborted) return opened?.cancel();
      leg = opened;
      if (!leg) return stop({ t: 'unavailable' });
      for (const timer of timers.splice(0)) clearTimeout(timer);
      timers.push(setTimeout(() => stop({ t: 'ended', reason: 'timeout' }), maxMs));
      const pickup = setTimeout(() => stop({ t: 'unavailable' }), pickupMs);
      timers.push(pickup);
      // A conversation that never started was not ended: the page is told voice is not available.
      let joined = false;
      void leg.ended.then(() => stop({ t: joined ? 'ended' : 'unavailable' }));
      void leg.session.then((id) => {
        if (signal.aborted) return;
        const bus = deps.bus;
        const ref = bus?.session(id);
        if (bus && ref && ref.scopeId === hello.receptionist) {
          timing = replyDelay((turn, ms) =>
            emitSafely(bus, { ...ref, type: 'runtime.signal', data: { signal: 'reply_delay', turn, ms } }),
          );
          const unsubscribe = bus.subscribe({ scopeId: ref.scopeId, sessionId: id }, (event) => {
            if (event.type === 'turn.heard') timing?.heard(event.data.turn);
          });
          signal.addEventListener('abort', unsubscribe, { once: true });
        }
        joined = true;
        clearTimeout(pickup);
        notify({ t: 'session', id });
      });
      const capture = await leg.join(
        (pcm) => {
          if (signal.aborted || socket.readyState !== socket.OPEN) return;
          // A slow link drops the assistant's audio rather than letting it fall behind.
          if (socket.bufferedAmount > SEND_BUFFER_BYTES) return;
          socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), { binary: true });
          timing?.output(pcm);
        },
        signal,
        () => stop({ t: 'ended' }),
      );
      if (signal.aborted) return;
      publish = capture;
      void pump();
    }
  }
}
