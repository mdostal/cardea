import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { operationsForScopes, registerGuards } from '../../src/control/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  createOperatorToken,
  createTokenRecord,
  createTokenResolver,
  readOperatorToken,
  TOKENS_FILE,
} from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, track } from '../http/support.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-scopes-'));
  dirs.push(dir);
  return dir as HomePath;
}

describe('R0.18 operator scopes and registry validation (B6b.6)', () => {
  it('read-only token cannot call a mutating operation', async () => {
    const home = tempHome();
    createOperatorToken(home);
    const { token: readToken } = createTokenRecord(home, { name: 'read', scopes: ['read'], receptionists: 'all' });

    // tokens.json is 0600 and holds no secret values.
    const metaPath = join(home, TOKENS_FILE);
    expect(statSync(metaPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(metaPath, 'utf8')).not.toContain(readToken.reveal());

    const listReceptionists = async () => RECEPTIONISTS;
    const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
    const control = Object.assign(
      async (app: FastifyInstance) => {
        registerGuards(app, { bindHost: '127.0.0.1', env: {} });
        await app.register(createApiPlugin(operations, { home, services }));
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

    // Read operation succeeds with the read-only token.
    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(readToken.reveal()), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(ok.statusCode).toBe(200);

    // Mutating write and admin operations are refused with 403 forbidden.
    const writeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/receptionist.add',
      headers: { ...bearer(readToken.reveal()), 'content-type': 'application/json' },
      payload: JSON.stringify({ slug: 'studio', brand: 'Studio', type: 'incoming-calls' }),
    });
    expect(writeRes.statusCode).toBe(403);
    expect(writeRes.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });

    const adminRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/token.rotate',
      headers: { ...bearer(readToken.reveal()), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(adminRes.statusCode).toBe(403);
    expect(adminRes.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
  });

  it('mcp tool list follows the scope', () => {
    const readOnly = operationsForScopes(operations, ['read'], 'mcp');
    const names = readOnly.map((o) => o.name);
    expect(names).toContain('status.get');
    expect(names).toContain('doctor.run');
    expect(names).not.toContain('receptionist.add');
    expect(names).not.toContain('token.rotate');
    expect(names).not.toContain('messages.list');
    for (const op of readOnly) {
      expect(op.scopes).toEqual(['read']);
    }
  });

  it('mutating operation must declare write or admin', () => {
    const base: AnyOperation = {
      name: 'example.mutate',
      description: 'Mutates state.',
      input: z.strictObject({}),
      output: z.strictObject({}),
      surfaces: { cli: true, api: true, mcp: true },
      scopes: ['read'],
      mutates: true,
      handler: async () => ({}),
    };

    expect(() => createOperationRegistry([base])).toThrow(/mutates state and must declare write or admin/);
    expect(() => createOperationRegistry([{ ...base, scopes: ['read_sensitive'] }])).toThrow(
      /mutates state and must declare write or admin/,
    );
    expect(() => createOperationRegistry([{ ...base, scopes: [] }])).toThrow(/empty scope list/);
    expect(() => createOperationRegistry([{ ...base, scopes: ['unknown' as 'read'] }])).toThrow(/unknown scope/);
    expect(() => createOperationRegistry([{ ...base, scopes: ['write'], mutates: true }])).not.toThrow();
    expect(() => createOperationRegistry([{ ...base, scopes: ['admin'], mutates: true }])).not.toThrow();
  });
});
