// A stand-in for Plivo's Agents API on 127.0.0.1 (PANT-3647): it keeps agents, their applications, numbers and runs
// in memory and records every request it gets, so `phone_agent.plivo` and the public routes are tested end to end
// without the network. Made-up ids and 555 numbers only: no real account, number or application id.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A made-up Auth ID and Auth Token: never real ones. */
export const FAKE_PLIVO_AUTH_ID = 'MAFAKE00000000000000';
export const FAKE_PLIVO_AUTH_TOKEN = 'fake_plivo_token_000000000000000';
/** A number already in the fake account. */
export const FAKE_PLIVO_NUMBER = '+13125550142';

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

export interface FakePlivoRun {
  run_uuid: string;
  agent_uuid: string;
  status: string;
  started_at?: string;
  ended_at?: string;
  is_playground?: boolean;
  logs?: unknown[];
}

export interface FakePlivoAgent {
  name: string;
  nodes: Record<string, unknown>[];
  connections: unknown[];
  /** The id of the application Plivo made for the agent. */
  appId: string;
  published: number;
}

export interface FakePlivo {
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  readonly agents: Map<string, FakePlivoAgent>;
  /** Application id → name. */
  readonly applications: Map<string, string>;
  /** Number digits (no plus) → the application id it answers with, or undefined. */
  readonly numbers: Map<string, string | undefined>;
  /** Agent id → run id → run. */
  readonly runs: Map<string, Map<string, FakePlivoRun>>;
  /** While true every request answers 503. */
  down: boolean;
  /** When set, the next publish answers 422 with this body. */
  refusePublish: unknown;
  /** The agent answering a number (E.164), or undefined. */
  answering(number: string): string | undefined;
  /** Every request body sent to Plivo, joined, for leak checks. */
  sent(): string;
  close(): Promise<void>;
}

/** Plivo's time format: "2026-12-27 15:00:00.000000+00:00". */
export function plivoStamp(ms: number): string {
  return `${new Date(ms).toISOString().replace('T', ' ').replace('Z', '')}000+00:00`;
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakePlivo(
  opts: { authId?: string; authToken?: string; numbers?: readonly string[] } = {},
): Promise<FakePlivo> {
  const authId = opts.authId ?? FAKE_PLIVO_AUTH_ID;
  const authToken = opts.authToken ?? FAKE_PLIVO_AUTH_TOKEN;
  const basic = `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`;
  const requests: RecordedRequest[] = [];
  const agents = new Map<string, FakePlivoAgent>();
  const applications = new Map<string, string>([['10000000000000001', 'Some other app']]);
  const numbers = new Map<string, string | undefined>(
    (opts.numbers ?? [FAKE_PLIVO_NUMBER]).map((n) => [n.replace(/^\+/, ''), undefined]),
  );
  const runs = new Map<string, Map<string, FakePlivoRun>>();
  const state: { down: boolean; refusePublish: unknown } = { down: false, refusePublish: undefined };
  let nextApp = 20000000000000001n;

  const agentOfApp = (appId: string | undefined) => {
    if (appId === undefined) return undefined;
    for (const [id, agent] of agents) if (agent.appId === appId) return id;
    return undefined;
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await bodyOf(req);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = decodeURIComponent(url.pathname);
      requests.push({ method: req.method ?? '', path, body });
      const send = (status: number, value?: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(value === undefined ? '' : JSON.stringify(value));
      };
      if (state.down) return send(503, { error: 'down' });
      const parts = path.split('/').filter((p) => p !== '');
      // v1 / Account / <auth_id> / ...rest
      if (parts[0] !== 'v1' || parts[1] !== 'Account') return send(404);
      if (req.headers.authorization !== basic || parts[2] !== authId) return send(401, { error: 'unauthorized' });
      const json = body === '' ? {} : (JSON.parse(body) as Record<string, unknown>);
      const [kind, id, sub, subId] = parts.slice(3);
      const method = req.method ?? '';
      const page = (objects: unknown[]) => send(200, { meta: { next: null, total_count: objects.length }, objects });

      if (kind === 'AgentFlow') {
        if (id === undefined) {
          if (method === 'GET') return page([...agents].map(([agent_uuid, a]) => ({ agent_uuid, name: a.name })));
          if (method === 'POST') {
            const agent_uuid = randomUUID();
            const appId = String(nextApp);
            nextApp += 1n;
            applications.set(appId, `PLIVO_CX_${agent_uuid}`);
            agents.set(agent_uuid, {
              name: String(json.name ?? ''),
              nodes: (json.nodes as Record<string, unknown>[]) ?? [],
              connections: (json.connections as unknown[]) ?? [],
              appId,
              published: 0,
            });
            return send(201, { agent_uuid });
          }
          return send(405);
        }
        const agent = agents.get(id);
        if (agent === undefined) return send(404, { error: 'not found' });
        if (sub === undefined) {
          if (method === 'POST') {
            agent.nodes = (json.nodes as Record<string, unknown>[]) ?? agent.nodes;
            agent.connections = (json.connections as unknown[]) ?? agent.connections;
            return send(202, { message: 'updated' });
          }
          if (method === 'DELETE') {
            agents.delete(id);
            applications.delete(agent.appId);
            for (const [n, app] of numbers) if (app === agent.appId) numbers.set(n, undefined);
            runs.delete(id);
            return send(204);
          }
          if (method === 'GET') return send(200, { agent_uuid: id, name: agent.name, nodes: agent.nodes });
          return send(405);
        }
        if (sub === 'Publish' && method === 'POST') {
          if (state.refusePublish !== undefined) {
            const refused = state.refusePublish;
            state.refusePublish = undefined;
            return send(422, refused);
          }
          agent.published += 1;
          return send(202);
        }
        if (sub === 'Number' && method === 'GET') {
          return page([...numbers].filter(([, app]) => app === agent.appId).map(([number]) => ({ number })));
        }
        if (sub === 'Run' && method === 'GET' && subId !== undefined) {
          const run = runs.get(id)?.get(subId);
          return run === undefined ? send(404, { error: 'not found' }) : send(200, run);
        }
        return send(404);
      }

      if (kind === 'Application') {
        if (id === undefined && method === 'GET') {
          return page([...applications].map(([app_id, app_name]) => ({ app_id, app_name })));
        }
        const name = id === undefined ? undefined : applications.get(id);
        if (name === undefined) return send(404, { error: 'not found' });
        if (method === 'GET') return send(200, { app_id: id, app_name: name });
        return send(405);
      }

      if (kind === 'Number') {
        if (id === undefined && method === 'GET') return page([...numbers.keys()].map((number) => ({ number })));
        if (id === undefined || !numbers.has(id)) return send(404, { error: 'not found' });
        if (method === 'GET') {
          const app = numbers.get(id);
          return send(200, {
            number: id,
            application: app === undefined ? null : `/v1/Account/${authId}/Application/${app}/`,
          });
        }
        if (method === 'POST') {
          const app = json.app_id;
          if (app === '' || app === null) numbers.set(id, undefined);
          else if (typeof app === 'string' && applications.has(app)) numbers.set(id, app);
          else return send(400, { error: 'no such application' });
          return send(202, { message: 'changed' });
        }
        return send(405);
      }
      return send(404);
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
    agents,
    applications,
    numbers,
    runs,
    get down() {
      return state.down;
    },
    set down(value: boolean) {
      state.down = value;
    },
    get refusePublish() {
      return state.refusePublish;
    },
    set refusePublish(value: unknown) {
      state.refusePublish = value;
    },
    answering: (number) => agentOfApp(numbers.get(number.replace(/^\+/, ''))),
    sent: () =>
      requests
        .map((r) => r.body)
        .filter((b) => b !== '')
        .join('\n'),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
