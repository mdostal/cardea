// Loopback servers for the test provider pack (PANT-2778): the fakes a spawned `cardea` binary reaches
// through CARDEA_TEST_PACK. Each listens on 127.0.0.1 on a port the system hands out.
//   fakeCarrierServer  Twilio REST: the pack's carrier client posts { method, uri, params, data } to /twilio
//   stubModelServer    an OpenAI-compatible chat completions endpoint that answers with scripted JSON
//   fetchFakeServer    an in-process fetch fake (Cal.com, Calendly, Google, speech) served on loopback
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
    // No connection is reused (PANT-4166): on a loaded machine a client could send on a kept-alive socket the
    // moment this server closes it as idle, and the call fails as unreachable.
    res.setHeader('connection', 'close');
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
  response_format?: { type: string; json_schema?: { schema: { properties?: Record<string, unknown> } } };
  max_tokens?: number;
}

/**
 * In scripted mode only conversation turns count toward asked and consume replies.
 * Summaries and contact updates may arrive after the next script is loaded.
 * A custom responder still sees every structured request.
 */
export async function stubModelServer(
  answer?: (request: ChatRequest) => unknown,
): Promise<LoopbackServer & { asked: ChatRequest[]; warmed: number; script(answers: readonly unknown[]): void }> {
  const asked: ChatRequest[] = [];
  let queue: unknown[] = [];
  let warmed = 0;
  let id = 0;
  const server = await listen(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      return sendJson(res, 404, { error: { message: 'not found' } });
    }
    const body = JSON.parse(await readBody(req)) as ChatRequest;
    const fields = body.response_format?.json_schema?.schema.properties;
    let content: string;
    if (body.response_format === undefined) {
      warmed += 1;
      content = 'ok';
    } else if (!answer && fields?.summary !== undefined) {
      content = JSON.stringify({ summary: 'The caller spoke with the receptionist.' });
    } else if (!answer && fields?.changes !== undefined) {
      content = JSON.stringify({ changes: [] });
    } else {
      asked.push(body);
      if (!answer && queue.length === 0)
        return sendJson(res, 503, { error: { message: 'the script has no more answers' } });
      const reply = answer ? answer(body) : queue.shift();
      // Ordinary scripted callers are not sellers, and bring work when sellers are heard out (PANT-3540).
      // Explicit pitch decisions take precedence.
      const plain = reply !== null && typeof reply === 'object';
      content = JSON.stringify(
        fields?.pitch !== undefined && plain
          ? { pitch: false, ...reply }
          : fields?.brings !== undefined && plain
            ? { brings: 'work', ...Object.fromEntries(Object.entries(reply).filter(([key]) => key !== 'pitch')) }
            : reply,
      );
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

/**
 * OpenAI's own Responses endpoint (`llm.openai`), for a run in which a person types the key (PANT-3396): a request
 * without exactly that key is refused, as the provider refuses it. Each request takes the next scripted answer.
 */
export async function responsesModelServer(
  key: string,
  answers: readonly unknown[],
): Promise<LoopbackServer & { answered(): number; refused(): number }> {
  const queue = [...answers];
  let answered = 0;
  let refused = 0;
  const server = await listen(async (req, res) => {
    await readBody(req);
    // The setup's live key check (PANT-3360) lists the models with the key, as OpenAI answers it.
    const keyCheck = req.method === 'GET' && req.url?.split('?')[0]?.endsWith('/v1/models') === true;
    if (!keyCheck && (req.method !== 'POST' || !req.url?.endsWith('/responses')))
      return sendJson(res, 404, { error: {} });
    if (req.headers.authorization !== `Bearer ${key}`) {
      refused += 1;
      return sendJson(res, 401, { error: { message: 'wrong key', type: 'invalid_request_error' } });
    }
    if (keyCheck) return sendJson(res, 200, { object: 'list', data: [{ id: 'stub', object: 'model' }] });
    const answer = queue.shift();
    if (answer === undefined) return sendJson(res, 400, { error: { message: 'the script has no more answers' } });
    answered += 1;
    const content = [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }];
    sendJson(res, 200, {
      id: `resp-stub-${answered}`,
      object: 'response',
      created_at: 1767225600,
      status: 'completed',
      model: 'stub',
      output: [{ type: 'message', id: `msg-${answered}`, role: 'assistant', status: 'completed', content }],
      usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
    });
  });
  return { ...server, answered: () => answered, refused: () => refused };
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
