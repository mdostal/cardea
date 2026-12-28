// A stand-in for Retell AI's API on 127.0.0.1 (s28-phone-agent): it keeps instructions, agents and numbers in
// memory, records every request it gets, and signs requests the way the service does, so the adapter and the
// public routes are tested end to end without the network. Fake keys and 555 numbers only.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sign } from '../../src/adapters/phone-agent/retell/signature.js';

/** A made-up key: never a real one. */
export const FAKE_RETELL_KEY = 'key_fake_retell_0000000000000000';
/** A number already in the fake account. */
export const FAKE_RETELL_NUMBER = '+15555550142';

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: string;
}

export interface FakeRetellCall {
  call_id: string;
  agent_id: string;
  from_number?: string;
  to_number?: string;
  start_timestamp?: number;
  end_timestamp?: number;
  disconnection_reason?: string;
  transcript_object?: { role: string; content: string }[];
  call_cost?: { combined_cost: number };
}

export interface FakeRetell {
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  readonly llms: Map<string, Record<string, unknown>>;
  readonly agents: Map<string, Record<string, unknown>>;
  /** Number → the agent answering it, or undefined. */
  readonly numbers: Map<string, string | undefined>;
  /** Calls `get-call` returns. */
  readonly calls: Map<string, FakeRetellCall>;
  /** While true every request answers 503. */
  down: boolean;
  /** Every request body sent to the service, joined, for leak checks. */
  sent(): string;
  close(): Promise<void>;
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeRetell(opts: { key?: string; numbers?: readonly string[] } = {}): Promise<FakeRetell> {
  const key = opts.key ?? FAKE_RETELL_KEY;
  const requests: RecordedRequest[] = [];
  const llms = new Map<string, Record<string, unknown>>();
  const agents = new Map<string, Record<string, unknown>>();
  const numbers = new Map<string, string | undefined>(
    (opts.numbers ?? [FAKE_RETELL_NUMBER]).map((n) => [n, undefined]),
  );
  const calls = new Map<string, FakeRetellCall>();
  const state = { down: false };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await bodyOf(req);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = decodeURIComponent(url.pathname);
      requests.push({ method: req.method ?? '', path, authorization: req.headers.authorization, body });
      const send = (status: number, value?: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(value === undefined ? '' : JSON.stringify(value));
      };
      if (state.down) return send(503, { error: 'down' });
      if (req.headers.authorization !== `Bearer ${key}`) return send(401, { error: 'unauthorized' });
      const json = body === '' ? {} : (JSON.parse(body) as Record<string, unknown>);
      const [, op, id] = path.split('/');
      switch (`${req.method} ${op}`) {
        case 'GET list-voices':
          return send(200, [
            { voice_id: '11labs-Fake', voice_name: 'Fake voice' },
            { voice_id: 'openai-Fake', voice_name: 'Other fake voice' },
          ]);
        case 'GET list-phone-numbers':
          return send(
            200,
            [...numbers].map(([phone_number, agent_id]) => ({
              phone_number,
              inbound_agents: agent_id === undefined ? [] : [{ agent_id, weight: 1 }],
            })),
          );
        case 'POST create-retell-llm': {
          const llm_id = `llm_${randomUUID().replace(/-/g, '')}`;
          llms.set(llm_id, json);
          return send(201, { llm_id });
        }
        case 'POST create-agent': {
          const agent_id = `agent_${randomUUID().replace(/-/g, '')}`;
          agents.set(agent_id, json);
          return send(201, { agent_id });
        }
        case 'PATCH update-retell-llm':
          if (id === undefined || !llms.has(id)) return send(404);
          llms.set(id, { ...llms.get(id), ...json });
          return send(200, { llm_id: id });
        case 'PATCH update-agent':
          if (id === undefined || !agents.has(id)) return send(404);
          agents.set(id, { ...agents.get(id), ...json });
          return send(200, { agent_id: id });
        case 'PATCH update-phone-number': {
          if (id === undefined || !numbers.has(id)) return send(404);
          const inbound = json.inbound_agents as { agent_id: string }[] | undefined;
          numbers.set(id, inbound?.[0]?.agent_id);
          return send(200, { phone_number: id });
        }
        case 'DELETE delete-agent':
          if (id === undefined || !agents.delete(id)) return send(404);
          return send(204);
        case 'DELETE delete-retell-llm':
          if (id === undefined || !llms.delete(id)) return send(404);
          return send(204);
        case 'GET v2': {
          const callId = path.split('/')[3];
          const call = callId === undefined ? undefined : calls.get(callId);
          return call === undefined ? send(404) : send(200, call);
        }
        default:
          return send(404);
      }
    })().catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    llms,
    agents,
    numbers,
    calls,
    get down() {
      return state.down;
    },
    set down(value: boolean) {
      state.down = value;
    },
    sent: () => requests.map((r) => r.body).join('\n'),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The signature header the service would send for `body` at `atMs`. */
export function retellSignature(body: string, atMs: number, key = FAKE_RETELL_KEY): string {
  return sign(body, key, atMs);
}

/** A custom function request body, as the service posts it to a tool's url. */
export function retellQuestionBody(input: {
  callId: string;
  agentId: string;
  question: string;
  args: Record<string, unknown>;
  from?: string;
}): string {
  return JSON.stringify({
    name: input.question,
    call: {
      call_id: input.callId,
      agent_id: input.agentId,
      ...(input.from === undefined ? {} : { from_number: input.from }),
    },
    args: input.args,
  });
}

/** A `call_ended` webhook body. */
export function retellEndedBody(call: FakeRetellCall): string {
  return JSON.stringify({ event: 'call_ended', call });
}

/**
 * A fetch that sends what is meant for Retell's real address to this fake (PANT-3646), for a service whose Retell
 * settings name no address, as a person's do. Anything else is refused, so a test never reaches the internet.
 */
export function retellFetchTo(fake: Pick<FakeRetell, 'baseUrl'>): typeof fetch {
  const real = 'https://api.retellai.com';
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(real) && !url.startsWith(fake.baseUrl)) throw new Error(`not Retell: ${url}`);
    return fetch(url.startsWith(real) ? `${fake.baseUrl}${url.slice(real.length)}` : url, init);
  }) as typeof fetch;
}
