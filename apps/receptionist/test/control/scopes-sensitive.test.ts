import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { operationsForScopes, registerGuards } from '../../src/control/guards.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { untrusted } from '../../src/control/untrusted.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  createOperatorToken,
  createTokenRecord,
  createTokenResolver,
  readOperatorToken,
} from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import { settingsRulesShowOperation } from '../../src/operations/ops/rules.js';
import { rulesLearnOperation } from '../../src/operations/ops/your-rules.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, track } from '../http/support.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-sensitive-'));
  dirs.push(dir);
  return dir as HomePath;
}

function buildTestRegistry() {
  const publicReadOp: AnyOperation = {
    name: 'example.status',
    description: 'Non-sensitive read operation.',
    input: z.strictObject({}),
    output: z.strictObject({ ok: z.literal(true) }),
    surfaces: { cli: true, api: true, mcp: true },
    scopes: ['read'],
    mutates: false,
    handler: async () => ({ ok: true as const }),
  };

  const sensitiveTranscriptOp: AnyOperation = {
    name: 'example.transcript_read',
    description: 'Reads caller transcript.',
    input: z.strictObject({}),
    output: z.strictObject({
      transcript: untrusted(z.string(), { source: 'party' }),
    }),
    surfaces: { cli: true, api: true, mcp: true },
    scopes: ['read_sensitive'],
    mutates: false,
    handler: async () => ({ transcript: 'Caller said hello' }),
  };

  return createOperationRegistry([publicReadOp, sensitiveTranscriptOp]);
}

describe('R0.18 read_sensitive scope (B6b.25)', () => {
  it('read token cannot reach sensitive operations', async () => {
    const home = tempHome();
    createOperatorToken(home);
    const { token: readToken } = createTokenRecord(home, { name: 'read', scopes: ['read'], receptionists: 'all' });
    const operatorToken = readOperatorToken(home);

    const registry = buildTestRegistry();
    const listReceptionists = async () => RECEPTIONISTS;
    const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;

    const control = Object.assign(
      async (app: FastifyInstance) => {
        registerGuards(app, { bindHost: '127.0.0.1', env: {} });
        await app.register(createApiPlugin(registry, { home, services }));
      },
      { [Symbol.for('skip-override')]: true },
    );

    const app = track(
      createOperatorServer({
        version: 'test',
        host: '127.0.0.1',
        port: 0,
        logger: captureLogger().log,
        api: {
          readToken: async () => operatorToken.reveal(),
          resolveBearer: createTokenResolver(home),
          listReceptionists,
        },
        control,
      }),
    );
    await app.ready();

    // Operator token holds read_sensitive and succeeds.
    const opRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/example.transcript_read',
      headers: { ...bearer(operatorToken.reveal()), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(opRes.statusCode).toBe(200);

    // Read-only token gets 403 on read_sensitive operation.
    const readRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/example.transcript_read',
      headers: { ...bearer(readToken.reveal()), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(readRes.statusCode).toBe(403);
    expect(readRes.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });

    // Read-only token still reaches plain read operation.
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/example.status',
      headers: { ...bearer(readToken.reveal()), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(okRes.statusCode).toBe(200);
  });

  it('tool list omits read_sensitive operations', () => {
    const home = tempHome();
    const registry = buildTestRegistry();
    const services = {} as unknown as OperationServices;

    const readOps = operationsForScopes(registry, ['read'], 'mcp');
    expect(readOps.map((o) => o.name)).toEqual(['example.status']);

    const readServer = createMcpServer(registry, { home, services }, { scope: 'read' });
    expect(readServer.operations.map((o) => o.name)).toEqual(['example.status']);

    const fullServer = createMcpServer(registry, { home, services }, { scope: 'full' });
    expect(fullServer.operations.map((o) => o.name)).toEqual(['example.status', 'example.transcript_read']);
  });

  // PANT-3530: the Your rules screen opens settings.rules.show and rules.learn to a paired browser. Every paired
  // session holds read_sensitive (UI_SCOPES), but the never-say list and the learned rules stay behind the scope:
  // a token without it is refused before the handler runs.
  it('a token without read_sensitive cannot read the never-say list or learn rules', async () => {
    const home = tempHome();
    createOperatorToken(home);
    const { token } = createTokenRecord(home, { name: 'rw', scopes: ['read', 'write'], receptionists: 'all' });
    const registry = createOperationRegistry([
      settingsRulesShowOperation as AnyOperation,
      rulesLearnOperation as AnyOperation,
    ]);
    expect(operationsForScopes(registry, ['read', 'write'], 'api')).toEqual([]);

    const listReceptionists = async () => RECEPTIONISTS;
    const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
    const control = Object.assign(
      async (app: FastifyInstance) => {
        registerGuards(app, { bindHost: '127.0.0.1', env: {} });
        await app.register(createApiPlugin(registry, { home, services }));
      },
      { [Symbol.for('skip-override')]: true },
    );
    const app = track(
      createOperatorServer({
        version: 'test',
        host: '127.0.0.1',
        port: 0,
        logger: captureLogger().log,
        api: {
          readToken: async () => readOperatorToken(home).reveal(),
          resolveBearer: createTokenResolver(home),
          listReceptionists,
        },
        control,
      }),
    );
    await app.ready();
    const slug = RECEPTIONISTS[0]?.slug;
    for (const [name, payload] of [
      ['settings.rules.show', { slug }],
      ['rules.learn', { slug, text: 'Never say we are cheap.' }],
    ] as const) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/operations/${name}`,
        headers: { ...bearer(token.reveal()), 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      });
      expect(res.statusCode, name).toBe(403);
      expect(res.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
    }
  });
});
