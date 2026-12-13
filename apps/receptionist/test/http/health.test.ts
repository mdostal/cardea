import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { type ListenConfig, resolveListenConfig } from '../../src/core/listen-config.js';
import { startService } from '../../src/core/main.js';
import { version } from '../../src/core/version.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeHome } from '../store/fixtures.js';

const logger = pino({ level: 'silent' });
const manifest = (await import('../../package.json', { with: { type: 'json' } })).default as { version: string };

const open: FastifyInstance[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
});

describe('GET /health', () => {
  it('returns status ok, service cardea and the package version', async () => {
    const server = createOperatorServer({ version, host: '127.0.0.1', port: 0, logger });
    open.push(server);
    const response = await server.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(response.json()).toEqual({ status: 'ok', service: 'cardea', version: manifest.version });
    expect(response.body).toBe(`{"status":"ok","service":"cardea","version":"${manifest.version}"}`);
  });

  it('needs no token', async () => {
    const server = createOperatorServer({ version: '9.9.9-test', host: '127.0.0.1', port: 0, logger });
    open.push(server);
    const response = await server.inject({ method: 'GET', url: '/health', headers: {} });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ version: '9.9.9-test' });
  });
});

describe('operator service startup', () => {
  /** An initialised home with no receptionist: the registry and nothing else. */
  async function emptyHome(): Promise<HomePath> {
    const home = makeHome();
    await (await openSystemStore(home)).close();
    return home;
  }

  async function start(opts: { env?: Record<string, string>; config?: ListenConfig } = {}) {
    const service = await startService({ home: await emptyHome(), logger, ...opts });
    open.push(service.listeners.operator);
    return service;
  }

  it('binds loopback by default', async () => {
    expect(resolveListenConfig({})).toEqual({ operator: { host: '127.0.0.1', port: 8752 } });
    const service = await start({ config: { operator: { ...resolveListenConfig({}).operator, port: 0 } } });
    const address = service.listeners.operator.server.address() as AddressInfo;
    expect(address.address).toBe('127.0.0.1');
    expect(address.port).toBeGreaterThan(0);
    expect(service.operatorUrl).toBe(`http://127.0.0.1:${address.port}`);
    expect(service.publicUrl).toBeUndefined();
    const response = await fetch(`${service.operatorUrl}/health`);
    expect(await response.json()).toEqual({ status: 'ok', service: 'cardea', version: manifest.version });
  });

  it('uses CARDEA_PORT when it is set', async () => {
    const probe = await start({ config: { operator: { host: '127.0.0.1', port: 0 } } });
    const free = (probe.listeners.operator.server.address() as AddressInfo).port;
    await probe.close();
    const service = await start({ env: { CARDEA_PORT: String(free) } });
    expect((service.listeners.operator.server.address() as AddressInfo).port).toBe(free);
  });

  it('accepts CARDEA_HOST=0.0.0.0', async () => {
    expect(resolveListenConfig({ CARDEA_HOST: '0.0.0.0', CARDEA_PORT: '9000' })).toEqual({
      operator: { host: '0.0.0.0', port: 9000 },
    });
  });

  it.each(['abc', '-1', '65536', '1.5', ' 80'])('rejects CARDEA_PORT=%j before anything listens', async (port) => {
    await expect(start({ env: { CARDEA_PORT: port } })).rejects.toThrow(/CARDEA_PORT/);
  });
});
