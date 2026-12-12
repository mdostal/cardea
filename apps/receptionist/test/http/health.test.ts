import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { startOperatorService } from '../../src/core/main.js';
import { version } from '../../src/core/version.js';
import { createOperatorServer } from '../../src/http/operator.js';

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
  it('binds loopback by default', async () => {
    const server = await startOperatorService({ env: { CARDEA_PORT: '0' }, logger });
    open.push(server);
    const address = server.server.address() as AddressInfo;
    expect(address.address).toBe('127.0.0.1');
    expect(address.port).toBeGreaterThan(0);
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(await response.json()).toEqual({ status: 'ok', service: 'cardea', version: manifest.version });
  });

  it('uses CARDEA_PORT when it is set', async () => {
    const probe = await startOperatorService({ env: { CARDEA_PORT: '0' }, logger });
    const free = (probe.server.address() as AddressInfo).port;
    await probe.close();
    const server = await startOperatorService({ env: { CARDEA_PORT: String(free) }, logger });
    open.push(server);
    expect((server.server.address() as AddressInfo).port).toBe(free);
  });

  it('defaults to port 8752 and host 127.0.0.1', async () => {
    const { operatorConfig } = await import('../../src/core/main.js');
    expect(operatorConfig({})).toEqual({ host: '127.0.0.1', port: 8752 });
    expect(operatorConfig({ CARDEA_HOST: '0.0.0.0', CARDEA_PORT: '9000' })).toEqual({ host: '0.0.0.0', port: 9000 });
  });

  it.each(['abc', '-1', '65536', '1.5', ' 80'])('rejects CARDEA_PORT=%j', async (port) => {
    const { operatorConfig } = await import('../../src/core/main.js');
    expect(() => operatorConfig({ CARDEA_PORT: port })).toThrow(/CARDEA_PORT/);
  });
});
