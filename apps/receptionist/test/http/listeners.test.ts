import { type AddressInfo, connect } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { type ListenConfig, ListenConfigError, resolveListenConfig } from '../../src/core/listen-config.js';
import { createAdapterMechanism, startService } from '../../src/core/main.js';
import { createOperatorToken } from '../../src/home/token.js';
import { type Listeners, type StartListenersOptions, startListeners } from '../../src/http/listeners.js';
import { PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { writeSystemAudit } from '../../src/log/audit.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { CHANNEL, fakeInstance, routedDescriptor } from '../public/support.js';
import { makeHome, onCleanup } from '../store/fixtures.js';
import { freePort } from '../support/free-port.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from './support.js';

const LOOPBACK = '127.0.0.1';
const BOTH: ListenConfig = { operator: { host: LOOPBACK, port: 0 }, public: { host: LOOPBACK, port: 0 } };

async function start(overrides: Partial<StartListenersOptions> = {}): Promise<Listeners> {
  const listeners = await startListeners({
    config: BOTH,
    readToken: async () => TOKEN,
    listReceptionists: async () => RECEPTIONISTS,
    audit: async () => {},
    log: captureLogger().log,
    ...overrides,
  });
  track(listeners.operator);
  track(listeners.public);
  return listeners;
}

function portOf(server: FastifyInstance | undefined): number {
  if (server === undefined) throw new Error('the listener was not started');
  return (server.server.address() as AddressInfo).port;
}

/** Two ports nothing listens on, on loopback. */
async function freePorts(): Promise<[number, number]> {
  return [await freePort(), await freePort()];
}

/** True when something accepts a connection on the loopback port. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: LOOPBACK, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

describe('R0.7 listeners and trust boundary', () => {
  it('wrong listener returns 404', async () => {
    const { operator, public: open } = await start();
    const get = async (port: number, path: string, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://${LOOPBACK}:${port}${path}`, { headers });
      return { status: response.status, body: await response.text() };
    };

    // Public and webhook paths do not exist on the operator listener, token or no token.
    for (const path of ['/public/intake', '/public/', '/webhooks/carrier', '/webhooks/carrier/voice?x=1']) {
      for (const headers of [{}, bearer(TOKEN)]) {
        const response = await get(portOf(operator), path, headers);
        expect(response.status, path).toBe(404);
        expect(JSON.parse(response.body)).toEqual({ error: 'not_found' });
      }
    }
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await fetch(`http://${LOOPBACK}:${portOf(operator)}/webhooks/carrier`, {
        method,
        headers: bearer(TOKEN),
      });
      expect(response.status, method).toBe(404);
    }

    // Operator routes do not exist on the public listener, token or no token.
    for (const path of ['/health', '/api/v1/status', '/api/v1/', '/api']) {
      for (const headers of [{}, bearer(TOKEN)]) {
        expect(await get(portOf(open), path, headers), path).toEqual({ status: 404, body: PUBLIC_NOT_FOUND_BODY });
      }
    }

    // The two are separate instances on separate ports, and each still serves its own side.
    expect(open).not.toBe(operator);
    expect(portOf(open)).not.toBe(portOf(operator));
    expect((await get(portOf(operator), '/health')).status).toBe(200);
    expect((await get(portOf(operator), '/api/v1/status', bearer(TOKEN))).status).toBe(200);
    expect((await get(portOf(operator), '/api/v1/status')).status).toBe(401);
  });

  it('refuses one port for both', async () => {
    expect(() => resolveListenConfig({ CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9100' })).toThrow(ListenConfigError);
    expect(() => resolveListenConfig({ CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9100' })).toThrow(
      /both set to port 9100.*CARDEA_PUBLIC_PORT.*CARDEA_PORT/,
    );

    // The startup sequence refuses the same thing itself, before the audit row and before any socket.
    const [port] = await freePorts();
    const audited: unknown[] = [];
    const { log, lines } = captureLogger();
    await expect(
      start({
        config: { operator: { host: LOOPBACK, port }, public: { host: LOOPBACK, port } },
        audit: async (row) => {
          audited.push(row);
        },
        log,
      }),
    ).rejects.toThrow(ListenConfigError);
    expect(audited).toEqual([]);
    expect(lines).toEqual([]);
    expect(await listening(port)).toBe(false);
  });

  it('enabling the public listener is audited', async () => {
    const home = makeHome();
    const registry = await openSystemStore(home);
    onCleanup(() => registry.close());
    const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => store.close());
    const { log, lines } = captureLogger();

    const { public: open } = await start({ audit: (row) => writeSystemAudit(store, row), log });

    expect(await registry.listSystemAudit()).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        kind: 'public_listener_enabled',
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        receptionistId: null,
      },
    ]);
    const records = lines.map((line) => JSON.parse(line)).filter((r) => r.msg === 'public listener enabled');
    expect(records).toEqual([expect.objectContaining({ level: 40, host: LOOPBACK, port: 0 })]);
    expect(open).toBeDefined();

    // The row is typed: it names no receptionist and carries no free text.
    await expect(
      writeSystemAudit(store, { kind: 'public_listener_enabled', note: 'free text' } as never),
    ).rejects.toThrow(/audit row refused/);
    await expect(
      writeSystemAudit(store, {
        kind: 'public_listener_enabled',
        receptionistId: '00000000-0000-4000-8000-000000000000',
      } as never),
    ).rejects.toThrow(/audit row refused/);
  });

  it('with the public listener off there is no public instance, no audit row and no log line', async () => {
    const audited: unknown[] = [];
    const { log, text } = captureLogger();
    const listeners = await start({
      config: { operator: { host: LOOPBACK, port: 0 } },
      audit: async (row) => {
        audited.push(row);
      },
      log,
    });
    expect(listeners.public).toBeUndefined();
    expect(audited).toEqual([]);
    expect(text()).not.toContain('public listener enabled');
    expect((listeners.operator.server.address() as AddressInfo).address).toBe(LOOPBACK);
    expect(resolveListenConfig({}).public).toBeUndefined();
    expect(resolveListenConfig({ CARDEA_PUBLIC_HOST: '0.0.0.0', CARDEA_PUBLIC_PORT: '' }).public).toBeUndefined();
  });

  it('audit is written before listen; a failed write aborts', async () => {
    const [operatorPort, publicPort] = await freePorts();
    const config: ListenConfig = {
      operator: { host: LOOPBACK, port: operatorPort },
      public: { host: LOOPBACK, port: publicPort },
    };

    // At the moment the audit row is written, the log line exists and neither port is open.
    const { log, text } = captureLogger();
    const seen: { row: unknown; logged: boolean; operatorOpen: boolean; publicOpen: boolean }[] = [];
    const listeners = await start({
      config,
      log,
      audit: async (row) => {
        seen.push({
          row,
          logged: text().includes('public listener enabled'),
          operatorOpen: await listening(operatorPort),
          publicOpen: await listening(publicPort),
        });
      },
    });
    expect(seen).toEqual([
      { row: { kind: 'public_listener_enabled' }, logged: true, operatorOpen: false, publicOpen: false },
    ]);
    expect(await listening(operatorPort)).toBe(true);
    expect(await listening(publicPort)).toBe(true);
    await listeners.operator.close();
    await listeners.public?.close();

    // A failed audit write aborts startup: the error surfaces and nothing listens.
    await expect(
      start({
        config,
        audit: async () => {
          throw new Error('audit write failed');
        },
      }),
    ).rejects.toThrow('audit write failed');
    expect(await listening(operatorPort)).toBe(false);
    expect(await listening(publicPort)).toBe(false);
  });

  it('a public listener that cannot bind leaves no operator listener behind', async () => {
    const blocker = await start({ config: { operator: { host: LOOPBACK, port: 0 } } });
    const taken = portOf(blocker.operator);
    const [operatorPort] = await freePorts();
    await expect(
      start({ config: { operator: { host: LOOPBACK, port: operatorPort }, public: { host: LOOPBACK, port: taken } } }),
    ).rejects.toThrow(/EADDRINUSE/);
    expect(await listening(operatorPort)).toBe(false);
  });

  it('second start refuses on the bind', async () => {
    const home = makeHome();
    await (await openSystemStore(home)).close();
    createOperatorToken(home);
    const log = captureLogger().log;

    const first = await startService({ home, logger: log, config: { operator: { host: LOOPBACK, port: 0 } } });
    track(first.listeners.operator);
    const port = portOf(first.listeners.operator);

    // The same home and the same port, as a second `cardea start` would ask for.
    const second = startService({ home, logger: log, env: { CARDEA_PORT: String(port) } });
    await expect(second).rejects.toThrow(
      new RegExp(`^Cardea did not start: port ${port} on 127\\.0\\.0\\.1 is already in use \\(EADDRINUSE\\)`),
    );
    await expect(second).rejects.toThrow(/CARDEA_PORT/);

    // The first service is untouched.
    expect((await fetch(`${first.operatorUrl}/health`)).status).toBe(200);
  });

  it('the composition root writes the audit row when the public listener is on, and none when it is off', async () => {
    const home = makeHome();
    await (await openSystemStore(home)).close();
    const { log, text } = captureLogger();
    const audit = async () => {
      const registry = await openSystemStore(home);
      try {
        return (await registry.listSystemAudit()).map((row) => row.kind);
      } finally {
        await registry.close();
      }
    };

    const off = await startService({ home, logger: log, config: { operator: { host: LOOPBACK, port: 0 } } });
    track(off.listeners.operator);
    expect(off.publicUrl).toBeUndefined();
    expect(await audit()).toEqual([]);

    // A public port alone does not open the listener: here no adapter declares routes.
    const unused = await startService({
      home,
      logger: log,
      config: BOTH,
      mechanism: createAdapterMechanism({ env: {}, adapters: ADAPTERS.filter((adapter) => !adapter.routes?.length) }),
    });
    track(unused.listeners.operator);
    expect(unused.publicUrl).toBeUndefined();
    expect(await audit()).toEqual([]);

    const mechanism = createAdapterMechanism({
      env: {},
      capabilities: [CHANNEL],
      adapters: [routedDescriptor('channel.fake', (scopeId) => fakeInstance(scopeId))],
      choose: () => null,
    });
    const on = await startService({ home, logger: log, config: BOTH, mechanism });
    onCleanup(() => on.close());
    expect(await audit()).toEqual(['public_listener_enabled']);
    expect(text()).toContain('public listener enabled');
    expect(on.publicUrl).toBe(`http://${LOOPBACK}:${portOf(on.listeners.public)}`);
    // No route id is bound: the public listener answers every operator path with its one 404.
    for (const path of ['/', '/health', '/api/v1/status']) {
      const response = await fetch(`${on.publicUrl}${path}`);
      expect({ status: response.status, body: await response.text() }).toEqual({
        status: 404,
        body: PUBLIC_NOT_FOUND_BODY,
      });
    }
  });

  it('public host defaults to loopback', async () => {
    expect(resolveListenConfig({ CARDEA_PUBLIC_PORT: '9101' })).toEqual({
      operator: { host: LOOPBACK, port: 8752 },
      public: { host: LOOPBACK, port: 9101 },
    });
    // The public address never follows CARDEA_HOST.
    expect(resolveListenConfig({ CARDEA_HOST: '0.0.0.0', CARDEA_PORT: '9000', CARDEA_PUBLIC_PORT: '9101' })).toEqual({
      operator: { host: '0.0.0.0', port: 9000 },
      public: { host: LOOPBACK, port: 9101 },
    });
    expect(resolveListenConfig({ CARDEA_PUBLIC_PORT: '9101', CARDEA_PUBLIC_HOST: '0.0.0.0' }).public).toEqual({
      host: '0.0.0.0',
      port: 9101,
    });

    const [operatorPort, publicPort] = await freePorts();
    const { public: open } = await start({
      config: resolveListenConfig({ CARDEA_PORT: String(operatorPort), CARDEA_PUBLIC_PORT: String(publicPort) }),
    });
    expect(open?.server.address()).toMatchObject({ address: LOOPBACK, port: publicPort });
  });

  it('refuses equal ports after resolution', () => {
    // 8752 is the operator default, so naming it for the public listener alone is the same port.
    expect(() => resolveListenConfig({ CARDEA_PUBLIC_PORT: '8752' })).toThrow(/both set to port 8752/);
    expect(() => resolveListenConfig({ CARDEA_PUBLIC_PORT: '08752' })).toThrow(ListenConfigError);
    // Different specific addresses on one port are refused too: the two never share a port.
    expect(() =>
      resolveListenConfig({ CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9100', CARDEA_PUBLIC_HOST: '192.0.2.10' }),
    ).toThrow(ListenConfigError);
    expect(() => resolveListenConfig({ CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9101' })).not.toThrow();
  });

  it('refuses wildcard against specific on one port', () => {
    const cases: Record<string, string>[] = [
      { CARDEA_HOST: '0.0.0.0', CARDEA_PUBLIC_HOST: '127.0.0.1' },
      { CARDEA_HOST: '127.0.0.1', CARDEA_PUBLIC_HOST: '0.0.0.0' },
      { CARDEA_HOST: '::', CARDEA_PUBLIC_HOST: '127.0.0.1' },
      { CARDEA_HOST: '192.0.2.10', CARDEA_PUBLIC_HOST: '::' },
      { CARDEA_HOST: '0.0.0.0' },
      { CARDEA_PUBLIC_HOST: '::' },
    ];
    for (const hosts of cases) {
      const env = { ...hosts, CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9100' };
      expect(() => resolveListenConfig(env), JSON.stringify(hosts)).toThrow(ListenConfigError);
      expect(() => resolveListenConfig(env), JSON.stringify(hosts)).toThrow(/listens on every address/);
      // The same addresses on two ports are fine.
      expect(() => resolveListenConfig({ ...env, CARDEA_PUBLIC_PORT: '9101' })).not.toThrow();
    }
  });

  it('validates port values', () => {
    const bad = ['0', '65536', '99999', '-1', '1.5', ' 80', '80 ', 'abc', '8752x', '1e3', '0x50', '+80', '８０'];
    for (const variable of ['CARDEA_PORT', 'CARDEA_PUBLIC_PORT']) {
      for (const value of bad) {
        const attempt = () => resolveListenConfig({ [variable]: value });
        expect(attempt, `${variable}=${value}`).toThrow(ListenConfigError);
        expect(attempt, `${variable}=${value}`).toThrow(
          new RegExp(`^${variable} must be a whole number from 1 to 65535`),
        );
      }
    }
    expect(resolveListenConfig({ CARDEA_PORT: '1', CARDEA_PUBLIC_PORT: '65535' })).toEqual({
      operator: { host: LOOPBACK, port: 1 },
      public: { host: LOOPBACK, port: 65535 },
    });
    // Defaults: the operator listener on loopback port 8752, the public listener off.
    expect(resolveListenConfig({})).toEqual({ operator: { host: LOOPBACK, port: 8752 } });
    expect(resolveListenConfig({ CARDEA_HOST: '', CARDEA_PORT: '' })).toEqual({
      operator: { host: LOOPBACK, port: 8752 },
    });
    expect(resolveListenConfig({ CARDEA_HOST: '0.0.0.0' }).operator.host).toBe('0.0.0.0');

    for (const variable of ['CARDEA_HOST', 'CARDEA_PUBLIC_HOST']) {
      for (const value of ['not a host', '127.0.0.1:80', 'http://localhost', '*', '-x']) {
        expect(() => resolveListenConfig({ [variable]: value }), `${variable}=${value}`).toThrow(
          new RegExp(`^${variable} must be an IP address or a host name`),
        );
      }
    }
  });

  it('closes promptly even when a client holds a kept socket or open stream', async () => {
    const { createConnection } = await import('node:net');
    const { createOperatorServer } = await import('../../src/http/operator.js');
    for (const kind of ['preconnected', 'kept-stream'] as const) {
      const app = createOperatorServer({ host: '127.0.0.1', port: 0, version: '0.1.0', logger: captureLogger().log });
      app.get('/kept', (_req, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, { 'content-type': 'text/event-stream' });
        reply.raw.write(': open\n\n');
      });
      await app.listen({ host: LOOPBACK, port: 0 });
      const sock = createConnection(portOf(app), LOOPBACK);
      await new Promise<void>((resolve) => sock.once('connect', resolve));
      if (kind === 'kept-stream') {
        sock.write('GET /kept HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
        await new Promise((resolve) => sock.once('data', resolve));
      }
      const started = performance.now();
      await app.close();
      const elapsed = performance.now() - started;
      sock.destroy();
      expect(elapsed, kind).toBeLessThan(1000);
    }
  });
});
