// Loopback servers for the test provider pack (PANT-2778): the fakes a spawned `cardea` binary reaches
// through CARDEA_TEST_PACK. Each listens on 127.0.0.1 on a port the system hands out.
//   fakeCarrierServer  Twilio REST: the pack's carrier client posts { method, uri, params, data } to /twilio
//   stubModelServer    an OpenAI-compatible chat completions endpoint that answers with scripted JSON
//   fetchFakeServer    an in-process fetch fake (Cal.com, Calendly, Google, speech) served on loopback
//   recordingServer    any other provider host: records and answers 200
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFakeTwilioHttp, type FakeTwilioHttp, type FakeTwilioOptions } from './fake-twilio-http.js';

export interface LoopbackServer {
  /** `http://127.0.0.1:<port>`, no trailing slash. */
  url: string;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): Promise<LoopbackServer> {
  const server: Server = createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(error) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The fake carrier's REST API over loopback, backed by the in-process fake Twilio client. */
export async function fakeCarrierServer(
  opts: FakeTwilioOptions = {},
): Promise<LoopbackServer & { twilio: FakeTwilioHttp }> {
  const twilio = createFakeTwilioHttp(opts);
  const server = await listen(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/twilio') return sendJson(res, 404, { error: 'not found' });
    const { method, uri, params, data } = JSON.parse(await readBody(req)) as {
      method: string;
      uri: string;
      params: object;
      data: object;
    };
    const answer = await twilio.request({ method, uri, params, data });
    sendJson(res, 200, { statusCode: answer.statusCode, body: answer.body });
  });
  return { ...server, twilio };
}

export interface ChatRequest {
  model: string;
  messages: { role: string; content: unknown }[];
  response_format?: { type: string };
  max_tokens?: number;
}

/**
 * An OpenAI-compatible model server: a request with a JSON-schema response format gets the next scripted
 * answer, serialised; a plain one (the adapter's warm-up) gets "ok" and takes nothing from the script.
 */
export async function stubModelServer(): Promise<
  LoopbackServer & { asked: ChatRequest[]; warmed: number; script(answers: readonly unknown[]): void }
> {
  const asked: ChatRequest[] = [];
  let queue: unknown[] = [];
  let warmed = 0;
  let id = 0;
  const server = await listen(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      return sendJson(res, 404, { error: { message: 'not found' } });
    }
    const body = JSON.parse(await readBody(req)) as ChatRequest;
    let content: string;
    if (body.response_format === undefined) {
      warmed += 1;
      content = 'ok';
    } else {
      asked.push(body);
      if (queue.length === 0) return sendJson(res, 503, { error: { message: 'the script has no more answers' } });
      content = JSON.stringify(queue.shift());
    }
    id += 1;
    sendJson(res, 200, {
      id: `chatcmpl-stub-${id}`,
      object: 'chat.completion',
      created: 1767225600,
      model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  });
  return {
    ...server,
    asked,
    get warmed() {
      return warmed;
    },
    script(answers) {
      queue = [...answers];
    },
  };
}

/** Records every request (host header, method, path) and answers 200 with `{}`. */
export async function recordingServer(): Promise<LoopbackServer & { seen: { method: string; path: string }[] }> {
  const seen: { method: string; path: string }[] = [];
  const server = await listen(async (req, res) => {
    await readBody(req);
    seen.push({ method: req.method ?? '', path: req.url ?? '' });
    sendJson(res, 200, {});
  });
  return { ...server, seen };
}

/**
 * Serves an existing in-process fetch fake (fakeCalcom, fakeCalendly, fakeGoogle, fakeSpeech) on loopback:
 * each request is replayed against `origin` (the provider's real address) through `fetchImpl`, so the fake
 * sees the same URL, method, headers and body it would in process.
 */
export async function fetchFakeServer(
  fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>,
  origin: string,
): Promise<LoopbackServer & { seen: { method: string; path: string }[] }> {
  const seen: { method: string; path: string }[] = [];
  const server = await listen(async (req, res) => {
    const body = await readBody(req);
    const method = req.method ?? 'GET';
    seen.push({ method, path: req.url ?? '' });
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && name !== 'host' && name !== 'connection' && name !== 'content-length') {
        headers.set(name, value);
      }
    }
    const answer = await fetchImpl(new URL(req.url ?? '/', origin), {
      method,
      headers,
      ...(method === 'GET' || method === 'HEAD' ? {} : { body }),
    });
    const out = Buffer.from(await answer.arrayBuffer());
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/octet-stream' });
    res.end(out);
  });
  return { ...server, seen };
}
