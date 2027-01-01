// Passing one request on to a company and its answer back (PANT-4909). Trust rules:
// - of the page's headers only the ones named here go on. What a proxy or a program outside wrote about where a
//   request came from is thrown away; the company is told that it came through another program, always;
// - the company sees its own loopback address as Host and Origin, and the session of this device in place of the
//   token of the shared page;
// - neither a cookie, a redirect nor a web page of a company ever reaches the browser from here;
// - bytes pass as they come, and a reader that is slow holds the company back: nothing is collected here.
import { type ClientRequest, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { pipeline } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ASK_MS, type Companies, CompanyRefused, type CompanySession } from './companies.js';
import type { Company, Device } from './store.js';

/** A body up to this size is read before it is sent, so that it can be sent once more with a new session. */
export const WHOLE_BODY_BYTES = 256 * 1024;
/** How long a buffered request body may take to arrive before it is refused with 408. */
export const WHOLE_BODY_TIMEOUT_MS = 10_000;

const PASSED_HEADERS = [
  'accept',
  'content-type',
  'content-length',
  'last-event-id',
  'range',
  'if-range',
  'if-none-match',
  'if-modified-since',
] as const;

/** Between two programs only, or never let through from a company. */
const KEPT_BACK = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'set-cookie',
  'location',
]);

/** What the company is told of the request, whatever came with it. */
export function forwardedHeaders(origin: string, remote: string | undefined, host: string): OutgoingHttpHeaders {
  return {
    host: new URL(origin).host,
    origin,
    'x-forwarded-for': remote ?? 'unknown',
    'x-forwarded-proto': 'https',
    'x-forwarded-host': host,
  };
}

function wholeBody(request: IncomingMessage, timeoutMs: number, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) return Promise.reject(new CompanyRefused('company_down'));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onClose);
      fn();
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > WHOLE_BODY_BYTES) {
        request.pause();
        done(() => reject(new CompanyRefused('too_large')));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => done(() => resolve(Buffer.concat(chunks)));
    const onError = () => done(() => reject(new CompanyRefused('company_down')));
    const onClose = () => {
      if (!request.complete) done(() => reject(new CompanyRefused('company_down')));
    };
    const onAbort = () => {
      request.pause();
      done(() => reject(new CompanyRefused('company_down')));
    };
    const timer = setTimeout(() => {
      request.pause();
      done(() => reject(new CompanyRefused('request_timeout')));
    }, timeoutMs);
    timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('error', onError);
    request.once('close', onClose);
  });
}

/** Asks the company whether it still takes `session`: a call that answers at once and changes nothing. */
function taken(
  origin: string,
  session: CompanySession,
  told: OutgoingHttpHeaders,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.reject(new CompanyRefused('company_down'));
  return new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(ASK_MS);
    const combined = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
    let settled = false;
    const finish = (run: () => void) => {
      if (settled) return;
      settled = true;
      run();
    };
    const call = httpRequest(`${origin}/api/v1/ui/here`, {
      method: 'POST',
      agent: false,
      signal: combined,
      headers: {
        ...told,
        authorization: `Bearer ${session.token}`,
        'content-type': 'application/json',
        'content-length': 2,
      },
    });
    call.once('error', () => finish(() => reject(new CompanyRefused('company_down'))));
    call.once('response', (response) => {
      response.once('error', () => undefined);
      response.resume();
      finish(() => resolve(response.statusCode !== 401));
    });
    call.end('{}');
  });
}

/** A session `company` takes now: for what cannot be sent twice, a large body or a socket. */
export async function checkedSession(
  companies: Companies,
  company: Company,
  device: Device,
  told: (origin: string) => OutgoingHttpHeaders,
  signal?: AbortSignal,
): Promise<{ origin: string; session: CompanySession }> {
  if (signal?.aborted) throw new CompanyRefused('company_down');
  const session = await companies.session(company, device);
  if (signal?.aborted) throw new CompanyRefused('company_down');
  const origin = companies.origin(company);
  if (await taken(origin, session, told(origin), signal)) return { origin, session };
  if (signal?.aborted) throw new CompanyRefused('company_down');
  return { origin, session: await companies.again(company, device, session) };
}

/** A body longer than this waits a moment behind its headers, in which the company can refuse it. */
const LONG_BODY_BYTES = 16 * 1024;
const REFUSAL_WAIT_MS = 100;

export interface Forwarding {
  companies: Companies;
  company: Company;
  device: Device;
  method: 'GET' | 'POST';
  /** The company's own path, with the query as it came. */
  path: string;
  request: FastifyRequest;
  reply: FastifyReply;
  bodyTimeoutMs?: number;
}

/**
 * Passes the request on and the answer back. Resolves when the answer is through; `CompanyRefused` when there is none,
 * and then nothing was written yet.
 */
export async function forward(one: Forwarding): Promise<void> {
  const { companies, company, device, request, reply } = one;
  const incoming = request.raw;
  const told = (origin: string) =>
    forwardedHeaders(origin, incoming.socket.remoteAddress, String(incoming.headers.host ?? ''));
  const passed: OutgoingHttpHeaders = {};
  // A read has no body, whatever it says: the company would wait for one.
  for (const name of PASSED_HEADERS)
    if (incoming.headers[name] !== undefined && (one.method === 'POST' || !name.startsWith('content-')))
      passed[name] = String(incoming.headers[name]);

  const length = Number(incoming.headers['content-length'] ?? Number.NaN);
  const large = one.method === 'POST' && !(length <= WHOLE_BODY_BYTES);
  const long = one.method === 'POST' && !(length <= LONG_BODY_BYTES);

  let current: ClientRequest | undefined;
  let gone = false;
  const abort = new AbortController();
  reply.raw.once('close', () => {
    gone = true;
    abort.abort();
    current?.destroy();
  });

  /** Sends it with `session`; the answer once its head is there. */
  const send = (origin: string, session: CompanySession, body: Buffer | IncomingMessage | undefined) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      if (gone) return reject(new CompanyRefused('company_down'));
      const call = httpRequest(`${origin}${one.path}`, {
        method: one.method,
        agent: false,
        headers: { ...passed, ...told(origin), authorization: `Bearer ${session.token}` },
      });
      current = call;
      let sending = false;
      let answered = false;
      call.once('response', (response) => {
        answered = true;
        resolve(response);
      });
      call.on('error', () => reject(new CompanyRefused(sending ? 'too_large' : 'company_down')));
      const start = () => {
        if (answered || call.destroyed) return;
        sending = long;
        if (body === undefined || Buffer.isBuffer(body)) call.end(body);
        else body.pipe(call);
      };
      if (body !== undefined && !Buffer.isBuffer(body)) {
        body.on('error', () => call.destroy());
        // The rest of a body the company did not want is read and thrown away, so that the page gets the answer.
        call.on('close', () => {
          body.unpipe(call);
          body.resume();
        });
      }
      if (!long) return start();
      // A company refuses by the length alone and then hangs up. With the body already on its way that breaks the
      // connection and its answer is lost, so the headers go first.
      call.flushHeaders();
      call.once('socket', (socket) => {
        const wait = () => setTimeout(start, REFUSAL_WAIT_MS);
        if (socket.connecting) socket.once('connect', wait);
        else wait();
      });
    });

  let answer: IncomingMessage;
  if (large) {
    const unpin = companies.pin(company, device);
    try {
      const { origin, session } = await checkedSession(companies, company, device, told, abort.signal);
      answer = await send(origin, session, incoming);
    } finally {
      unpin();
    }
  } else {
    const body =
      one.method === 'POST'
        ? await wholeBody(incoming, one.bodyTimeoutMs ?? WHOLE_BODY_TIMEOUT_MS, abort.signal)
        : undefined;
    const session = await companies.session(company, device);
    answer = await send(companies.origin(company), session, body);
    if (answer.statusCode === 401) {
      answer.on('error', () => undefined);
      answer.resume();
      const next = await companies.again(company, device, session);
      answer = await send(companies.origin(company), next, body);
    }
  }
  // Still refused, or not what a company answers to a call: it is not there for this page.
  if (answer.statusCode === 401 || /^text\/html\b/i.test(String(answer.headers['content-type'] ?? ''))) {
    answer.destroy();
    throw new CompanyRefused('company_down');
  }

  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(answer.headers))
    if (!KEPT_BACK.has(name) && value !== undefined) headers[name] = value;
  // Door security headers are authoritative and cannot be overwritten by an upstream company response.
  headers['x-content-type-options'] = 'nosniff';
  headers['referrer-policy'] = 'no-referrer';
  // The rest of a body nobody reads any more would hold the connection.
  if (large && !incoming.complete) headers.connection = 'close';
  reply.hijack();
  reply.raw.writeHead(answer.statusCode ?? 502, headers);
  reply.raw.flushHeaders();
  await new Promise<void>((resolve) => pipeline(answer, reply.raw, () => resolve()));
}
