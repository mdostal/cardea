// The two sockets of a page, talking and speaking into a text box, passed on to a company (PANT-4909). Trust rules:
// - a socket opens only for a page of this address; the page's first message, within five seconds, holds the token of
//   the shared page, and that message goes on with the company's token in its place. Nothing goes on before it;
// - after it every frame passes as it came, both ways; how each side closed is told to the other;
// - whichever side reads slowly holds the other back, so the company sees a slow line and drops sound by its own rule.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { type Companies, CompanyRefused } from './companies.js';
import { checkedSession, forwardedHeaders } from './forward.js';
import type { Company, Device } from './store.js';

export const HELLO_MS = 5000;
/** The largest frame a page may send: more than either socket of a company takes. */
const PAGE_FRAME_BYTES = 16 * 1024;
/** The largest message a company may send, and what may wait for one that opens. */
const MOST_WAITING = 256 * 1024;
/** From here on the sender is held back, and let go again below the second number. */
const HOLD_BYTES = 32 * 1024;
const LET_GO_BYTES = 8 * 1024;
/** Sockets that have not said who they are. */
const MOST_UNKNOWN = 64;
/** Unauthenticated pending sockets allowed per remote IP, so one source cannot starve others. */
export const MOST_UNKNOWN_PER_IP = 16;

const REFUSED = JSON.stringify({ t: 'refused' });
const BUSY = JSON.stringify({ t: 'busy' });

export interface SocketTarget {
  tag: string;
  /** The company's own path, with its query. */
  path: string;
}

export interface SocketDeps {
  companies: Companies;
  signedIn(token: string): Device | undefined;
  company(tag: string): Company | undefined;
  /** Counts the socket against the device; what gives the place back, or undefined when there is none left. */
  enter(device: Device, company: Company, close: () => void, active?: () => boolean): (() => void) | undefined;
  onCompanyRemoved?(tag: string, deviceId: string): void;
  helloMs?: number;
  mostUnknownPerIp?: number;
}

/** The first message with the company's token where the page's was; undefined for one without a token. */
function parseHello(data: RawData, isBinary: boolean): { token: string; as(token: string): string } | undefined {
  if (isBinary) return undefined;
  try {
    const hello = JSON.parse(String(data)) as Record<string, unknown> | null;
    if (typeof hello !== 'object' || hello === null || typeof hello.token !== 'string') return undefined;
    return { token: hello.token, as: (token) => JSON.stringify({ ...hello, token }) };
  } catch {
    return undefined;
  }
}

/** Sends to `to`, and holds `from` back while too much waits there. */
function pass(from: WebSocket, to: WebSocket, data: RawData, isBinary: boolean): void {
  if (to.readyState !== WebSocket.OPEN) return;
  to.send(data as Buffer, { binary: isBinary }, () => {
    if (from.isPaused && to.bufferedAmount < LET_GO_BYTES) from.resume();
  });
  if (to.bufferedAmount > HOLD_BYTES) from.pause();
}

/** Closes `socket` the way the other side was closed; one that just broke off breaks off here too. */
function closeLike(socket: WebSocket, code: number, reason: Buffer): void {
  // A held socket would never read the other side's goodbye.
  socket.resume();
  if (socket.readyState === WebSocket.CONNECTING || code === 1006 || code === 1015) socket.terminate();
  else if (code === 1005) socket.close();
  else socket.close(code, reason);
}

export function createSockets(deps: SocketDeps) {
  const server = new WebSocketServer({ noServer: true, maxPayload: PAGE_FRAME_BYTES, perMessageDeflate: false });
  const perIpLimit = deps.mostUnknownPerIp ?? MOST_UNKNOWN_PER_IP;
  let unknown = 0;
  const unknownByIp = new Map<string, number>();

  function serve(page: WebSocket, target: SocketTarget, request: IncomingMessage): void {
    const ip = request.socket.remoteAddress ?? 'unknown';
    let company: WebSocket | undefined;
    let leave: (() => void) | undefined;
    let unpin: (() => void) | undefined;
    let over = false;
    let waiting: { data: RawData; isBinary: boolean }[] | undefined;
    const abort = new AbortController();
    unknown++;
    unknownByIp.set(ip, (unknownByIp.get(ip) ?? 0) + 1);
    const known = once(() => {
      unknown--;
      const left = (unknownByIp.get(ip) ?? 1) - 1;
      if (left <= 0) unknownByIp.delete(ip);
      else unknownByIp.set(ip, left);
    });
    const releasePin = () => {
      unpin?.();
      unpin = undefined;
    };
    const refuse = (text?: string, code = 1008) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      abort.abort();
      waiting = undefined;
      releasePin();
      page.resume();
      if (text !== undefined && page.readyState === WebSocket.OPEN) page.send(text);
      if (page.readyState === WebSocket.OPEN || page.readyState === WebSocket.CONNECTING) page.close(code);
      // If refuse() fired mid-chunk inside ws Receiver backpressure, unpause on next tick so the close reply is read.
      process.nextTick(() => {
        if (page.readyState === WebSocket.CLOSING) page.resume();
      });
    };
    const timer = setTimeout(() => refuse(REFUSED), deps.helloMs ?? HELLO_MS);
    page.on('error', () => page.terminate());
    page.on('close', (code, reason) => {
      over = true;
      clearTimeout(timer);
      abort.abort();
      waiting = undefined;
      known();
      leave?.();
      releasePin();
      if (company !== undefined) closeLike(company, code, reason);
    });

    page.on('message', (data, isBinary) => {
      if (over || page.readyState !== WebSocket.OPEN) return;
      if (company?.readyState === WebSocket.OPEN && waiting === undefined) return pass(page, company, data, isBinary);
      if (waiting !== undefined) {
        // Frames that were on their way before the pause took hold.
        waiting.push({ data, isBinary });
        if (waiting.length > 64) refuse(undefined, 1008);
        return;
      }
      clearTimeout(timer);
      const hello = parseHello(data, isBinary);
      const device = hello && deps.signedIn(hello.token);
      const asked = device && deps.company(target.tag);
      if (hello === undefined || device === undefined || asked === undefined) return refuse(REFUSED);
      known();
      leave = deps.enter(
        device,
        asked,
        () => page.terminate(),
        () => company !== undefined,
      );
      if (leave === undefined) return refuse(BUSY);
      waiting = [];
      page.pause();
      void connect(asked, device, hello.as).catch((error) => {
        releasePin();
        if (error instanceof CompanyRefused && error.code === 'company_removed_device') {
          deps.onCompanyRemoved?.(asked.tag, device.id);
          refuse(REFUSED, 1008);
          return;
        }
        page.resume();
        // Broken off, as when the company's own service is away.
        if (!over && (page.readyState === WebSocket.OPEN || page.readyState === WebSocket.CONNECTING)) page.close(1011);
      });
    });

    async function connect(asked: Company, device: Device, helloAs: (token: string) => string): Promise<void> {
      if (over || page.readyState !== WebSocket.OPEN) return;
      const told = (origin: string) =>
        forwardedHeaders(origin, request.socket.remoteAddress, String(request.headers.host ?? ''));
      unpin = deps.companies.pin(asked, device);
      const { origin, session } = await checkedSession(deps.companies, asked, device, told, abort.signal);
      if (over || page.readyState !== WebSocket.OPEN) {
        releasePin();
        return;
      }
      const headers = told(origin) as Record<string, string>;
      const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}${target.path}`, {
        headers,
        perMessageDeflate: false,
        maxPayload: MOST_WAITING,
        handshakeTimeout: 5000,
      });
      company = socket;
      const onAbort = () => socket.terminate();
      abort.signal.addEventListener('abort', onAbort, { once: true });
      socket.on('message', (data, isBinary) => {
        releasePin();
        pass(socket, page, data, isBinary);
      });
      const opened = new Promise<void>((resolve, reject) => {
        socket.once('open', resolve);
        socket.on('error', () => reject(new CompanyRefused('company_down')));
      });
      socket.on('close', (code, reason) => {
        abort.signal.removeEventListener('abort', onAbort);
        releasePin();
        if (!over) closeLike(page, code, reason);
      });
      await opened;
      if (over || page.readyState !== WebSocket.OPEN) {
        socket.terminate();
        releasePin();
        return;
      }
      socket.send(helloAs(session.token));
      const early = waiting ?? [];
      waiting = undefined;
      for (const { data, isBinary } of early) pass(page, socket, data, isBinary);
      if (!socket.isPaused) page.resume();
    }
  }

  return {
    /** Opens the socket of a request that passed every check but the token's. */
    accept(request: IncomingMessage, socket: Duplex, head: Buffer, target: SocketTarget): boolean {
      const ip = request.socket.remoteAddress ?? 'unknown';
      if (unknown >= MOST_UNKNOWN || (unknownByIp.get(ip) ?? 0) >= perIpLimit) return false;
      server.handleUpgrade(request, socket, head, (page) => serve(page, target, request));
      return true;
    },
    close(): void {
      for (const page of server.clients) page.terminate();
      server.close();
    },
  };
}

function once(run: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}
