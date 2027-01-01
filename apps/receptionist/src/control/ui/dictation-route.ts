// `GET /api/v1/ui/dictation` (PANT-3517, D110): speaking into a text box instead of typing. The browser sends the
// operator's microphone as 24 kHz mono PCM over one WebSocket on the operator listener; the route hands it to the
// receptionist's own speech-to-text (the same adapters, in the same order, as Talk by voice) and sends back only the
// words it wrote down. No conversation runs: nothing is answered, nothing is sent on, and the page puts the words in
// its box for the person to change before Send.
//
// Trust rules are the voice route's (PANT-3415): same origin, the signed-in browser session's token in the first
// message (never the address), and only a `ui` session with the write scope for that receptionist. The sound is
// never kept or logged: each frame goes to the speech service and is dropped, and nothing the browser sent is
// repeated except the words the speech service wrote down, back to the same socket.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { StreamingStt } from '../../contracts/meeting.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import type { VoiceSession } from './voice-route.js';

export const DICTATION_ROUTE = '/api/v1/ui/dictation';
/** The longest the first message may take, and one dictation may last. */
export const DICTATION_HELLO_MS = 5000;
export const DICTATION_MAX_MS = 5 * 60_000;
/** How often the token of an open dictation socket is looked up again, so a revoked device ends promptly. */
export const DICTATION_RECHECK_MS = 1_000;
/** One microphone message: at most 100 ms of 24 kHz PCM16, inside the socket's own payload limit. */
export const DICTATION_FRAME_BYTES = 4800;

/** What the browser is told, as `{ t }` text messages; the browser sends audio as binary messages. */
export type DictationNotice =
  | { t: 'listening' }
  | { t: 'words'; text: string }
  | { t: 'ended' }
  | { t: 'refused' }
  | { t: 'busy' }
  | { t: 'unavailable' };

export interface DictationRouteDeps {
  policy: OriginPolicy;
  readSession(presented: string): Promise<VoiceSession | undefined>;
  /** The receptionist's speech-to-text, as Talk by voice would use it; undefined when it has none. */
  listen(slug: string): Promise<StreamingStt | undefined>;
  /** Test seams. */
  limits?: { helloMs?: number; maxMs?: number; recheckMs?: number };
}

const SLUG = /^[a-z0-9-]{1,32}$/;

function parseHello(data: unknown): { token: string; receptionist: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { t, token, receptionist } = data as Record<string, unknown>;
  if (t !== 'start' || typeof token !== 'string' || typeof receptionist !== 'string') return undefined;
  if (token.length === 0 || token.length > 512 || !SLUG.test(receptionist)) return undefined;
  return { token, receptionist };
}

/** Registers the route; the voice route must be registered first, since it brings the WebSocket plugin. */
export function registerDictationRoute(app: FastifyInstance, deps: DictationRouteDeps): void {
  const helloMs = deps.limits?.helloMs ?? DICTATION_HELLO_MS;
  const maxMs = deps.limits?.maxMs ?? DICTATION_MAX_MS;
  const recheckMs = deps.limits?.recheckMs ?? DICTATION_RECHECK_MS;
  /** Browser sessions dictating now. */
  const dictating = new Set<string>();
  const sockets = new Set<WebSocket>();
  app.addHook('onClose', async () => {
    for (const socket of sockets) socket.terminate();
  });

  void app.register(async (routes) => {
    routes.route({
      method: 'GET',
      url: DICTATION_ROUTE,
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
    let done = false;
    let sessionId: string | undefined;
    let ears: ReturnType<StreamingStt> | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let recheck: ReturnType<typeof setInterval> | undefined;
    const notify = (notice: DictationNotice) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(notice));
    };
    const stop = (notice?: DictationNotice, code = 1000) => {
      if (done) return;
      done = true;
      for (const timer of timers) clearTimeout(timer);
      if (recheck !== undefined) {
        clearInterval(recheck);
        recheck = undefined;
      }
      ears?.close();
      ears = undefined;
      if (sessionId !== undefined) dictating.delete(sessionId);
      if (notice) notify(notice);
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(code);
      sockets.delete(socket);
    };
    socket.on('close', () => stop());
    socket.on('error', () => stop());
    timers.push(setTimeout(() => stop({ t: 'refused' }, 1008), helloMs));

    let started = false;
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (done) return;
      if (isBinary) {
        if (!started || data.byteLength === 0 || data.byteLength % 2 !== 0 || data.byteLength > DICTATION_FRAME_BYTES) {
          return stop(undefined, 1008);
        }
        // Audio before the speech service listens is dropped, never held.
        if (!ears) return;
        const pcm = new Int16Array(data.byteLength / 2);
        Buffer.from(pcm.buffer).set(data);
        ears.push(pcm);
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return stop(undefined, 1008);
      }
      if (started) {
        if ((message as { t?: unknown })?.t === 'stop') finishSoon();
        return;
      }
      started = true;
      void begin(message).catch(() => stop({ t: 'unavailable' }));
    });

    /** Stop: the words of the last sentence may still be on their way, so the speech service gets a moment. */
    let finishing = false;
    function finishSoon() {
      if (finishing) return;
      finishing = true;
      timers.push(setTimeout(() => stop({ t: 'ended' }), 1500));
    }

    async function begin(message: unknown) {
      const hello = parseHello(message);
      const session = hello && (await deps.readSession(hello.token).catch(() => undefined));
      if (done) return;
      if (!hello || !session?.scopes.includes('write') || !session.receptionists.includes(hello.receptionist)) {
        return stop({ t: 'refused' }, 1008);
      }
      if (dictating.has(session.id)) return stop({ t: 'busy' }, 1008);
      sessionId = session.id;
      dictating.add(session.id);
      recheck = setInterval(() => {
        void deps
          .readSession(hello.token)
          .catch(() => undefined)
          .then((current) => {
            if (done) return;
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
      for (const timer of timers.splice(0)) clearTimeout(timer);
      timers.push(setTimeout(() => stop({ t: 'ended' }), maxMs));
      const listening = await deps.listen(hello.receptionist);
      if (done) return;
      if (!listening) return stop({ t: 'unavailable' });
      ears = listening(
        (text) => {
          if (!done && text.trim()) notify({ t: 'words', text: text.trim() });
        },
        () => stop({ t: 'unavailable' }),
      );
      notify({ t: 'listening' });
    }
  }
}
