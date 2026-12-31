// A stand-in for the one address of several companies (s51), as `docs/contract.md` of the epic says it: it serves the
// built page with its mark, signs a device in, lists companies and devices, and passes the calls below a company's path
// on to that company, here a fake operator listener each. Bound to 127.0.0.1 on a free port; nothing reaches the network.
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSP, FAKE_TOKEN, type FakeServer, startFakeServer } from './fake-server.mjs';

export const DOOR_CODE = 'WXYZ-2345';
const DOOR_ID = 'dev_0123456789abcdef';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

export interface FakeCompany {
  tag: string;
  name: string;
  state: 'up' | 'starting' | 'down';
  /** Short name, business and usual name of each receptionist. */
  receptionists: string[][];
}

interface FakeDevice {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string;
  owed: string[];
}

export interface FakeDoor {
  url: string;
  /** Tokens it lets in; put one here to begin signed in. */
  tokens: Map<string, string>;
  companies: FakeCompany[];
  devices: FakeDevice[];
  /** Every call, with the company its path named; null for one at the root or of the door itself. */
  asked: { method: string; path: string; tag: string | null }[];
  close(): Promise<void>;
}

const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString();

/** `install: true` serves the page as one install does, at `/ui/` without the mark, for the first company. */
export async function startFakeDoor(companies: FakeCompany[], { install = false } = {}): Promise<FakeDoor> {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  const behind = new Map<string, FakeServer>();
  for (const one of companies) behind.set(one.tag, await startFakeServer({ receptionists: one.receptionists }));
  const tokens = new Map<string, string>();
  const devices: FakeDevice[] = [
    { id: 'dev_fedcba9876543210', label: 'Example phone', created_at: day(20), last_used_at: day(1), owed: [] },
  ];
  const asked: FakeDoor['asked'] = [];

  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  const refuse = (response: ServerResponse, status: number, code: string, message: string) =>
    json(response, status, { error: { code, message } });
  const read = async (from: IncomingMessage) => {
    let body = '';
    for await (const chunk of from) body += chunk;
    return JSON.parse(body || '{}') as Record<string, string>;
  };
  const deviceOf = (from: IncomingMessage) =>
    tokens.get((from.headers.authorization ?? '').replace(/^Bearer /, '')) ?? null;

  async function door(path: string, from: IncomingMessage, response: ServerResponse) {
    if (path === '/door/v1/session') {
      const sent = await read(from);
      if (sent.code !== DOOR_CODE) return refuse(response, 401, 'unauthorized', 'That code did not work.');
      const token = `door_${tokens.size}_0123456789`;
      tokens.set(token, DOOR_ID);
      devices.unshift({
        id: DOOR_ID,
        label: sent.device || 'This browser',
        created_at: day(0),
        last_used_at: day(0),
        owed: [],
      });
      return json(response, 200, { token, id: DOOR_ID, expires_at: day(-30) });
    }
    const device = deviceOf(from);
    if (device === null) return refuse(response, 401, 'door_signed_out', 'Sign in again.');
    if (path === '/door/v1/companies')
      return json(response, 200, { companies: companies.map(({ tag, name, state }) => ({ tag, name, state })) });
    for (const one of [...devices]) {
      if (one.owed.length === 0) continue;
      one.owed = one.owed.filter((name) => companies.some((c) => c.name === name && c.state !== 'up'));
      if (one.owed.length === 0) devices.splice(devices.indexOf(one), 1);
    }
    if (path === '/door/v1/devices')
      return json(response, 200, { devices: devices.map((one) => ({ ...one, this_one: one.id === device })) });
    const sent = await read(from);
    const at = devices.findIndex(({ id }) => id === sent.id);
    if (path === '/door/v1/devices/rename') {
      const one = devices[at];
      if (one) one.label = sent.label ?? '';
      return json(response, 200, { ok: true });
    }
    if (path === '/door/v1/devices/remove') {
      for (const [token, id] of tokens) if (id === sent.id) tokens.delete(token);
      const owed = companies.filter((c) => c.state === 'down').map((c) => c.name);
      const one = devices[at];
      // Listed for as long as a company has to be told of it.
      if (one && owed.length > 0) one.owed = owed;
      else if (one) devices.splice(at, 1);
      return json(response, 200, { ok: true, owed });
    }
    return refuse(response, 404, 'not_found', 'Unknown.');
  }

  function pass(to: FakeServer, path: string, from: IncomingMessage, response: ServerResponse) {
    const onward = request(
      `${to.url}${path}`,
      {
        method: from.method,
        headers: { ...from.headers, host: new URL(to.url).host, authorization: `Bearer ${FAKE_TOKEN}` },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    onward.on('error', () => response.destroy());
    response.on('close', () => onward.destroy());
    from.pipe(onward);
  }

  const server = createServer(async (from, response) => {
    const { pathname, search } = new URL(from.url ?? '/', 'http://127.0.0.1');
    const [, tag = null, rest = ''] = /^\/ui\/c\/([a-z0-9]{12})(\/.*)?$/.exec(pathname) ?? [];
    const route = tag === null ? pathname : rest;
    const service = /^\/(api\/|health$|door\/)/.test(route);
    if (service) asked.push({ method: from.method ?? 'GET', path: route, tag });

    if (service && !install) {
      if (tag === null) {
        if (route.startsWith('/door/')) return door(route, from, response);
        return refuse(response, 404, 'not_found', 'Unknown.');
      }
      const company = companies.find((one) => one.tag === tag);
      const to = behind.get(tag);
      if (!company || !to) return refuse(response, 404, 'company_unknown', 'This company is not here.');
      if (route !== '/health' && deviceOf(from) === null)
        return refuse(response, 401, 'door_signed_out', 'Sign in again.');
      if (company.state !== 'up') return refuse(response, 503, 'company_down', 'This company is not running.');
      return pass(to, `${route}${search}`, from, response);
    }
    if (service) {
      const to = behind.get(companies[0]?.tag ?? '');
      return to ? pass(to, `${route}${search}`, from, response) : response.destroy();
    }

    // The page and its files, named from `/ui/` as an install names them.
    const name = pathname.replace(/^\/ui\/?/, '');
    try {
      const file = extname(name) ? name : 'index.html';
      let body: Buffer | string = await readFile(join(dist, file));
      if (file === 'index.html') {
        body = body.toString('utf8').replace(/(\b(?:href|src)=")\.\//g, '$1/ui/');
        if (!install) body = body.replace('<head>', '<head><meta name="cardea-door" content="1">');
      }
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy': CSP,
        'cache-control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  if (!at || typeof at === 'string') throw new Error('fake door: no port');
  return {
    url: `http://127.0.0.1:${at.port}`,
    tokens,
    companies,
    devices,
    asked,
    async close() {
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
      for (const one of behind.values()) await one.close();
    },
  };
}

/** Three invented companies; each has a receptionist called `front-desk`, with a word nobody else has. */
export const exampleCompanies = (): FakeCompany[] => [
  {
    tag: 'k3v9q2m7x1ab',
    name: 'Example Studio',
    state: 'up',
    receptionists: [
      ['front-desk', 'Example Studio', 'Marigold, front desk'],
      ['studio-sales', 'Example Studio', 'Grace, sales'],
    ],
  },
  {
    tag: 'p8d4w6z0c5ef',
    name: 'Example Garden',
    state: 'up',
    receptionists: [
      ['front-desk', 'Example Garden', 'Juniper, front desk'],
      ['garden-team', 'Example Garden', 'Rowan, team assistant'],
    ],
  },
  {
    tag: 't1h7n3s9y2gj',
    name: 'Example Bakery',
    state: 'up',
    receptionists: [['front-desk', 'Example Bakery', 'Saffron, front desk']],
  },
];
