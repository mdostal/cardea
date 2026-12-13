import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  createOperatorToken,
  createTokenRecord,
  createTokenResolver,
  readOperatorToken,
} from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { bindOperations, createOperationRegistry, ForbiddenOperationError } from '../../src/operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, track } from '../http/support.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-receptionists-'));
  dirs.push(dir);
  return dir as HomePath;
}

describe('R0.18 per-receptionist token restriction (B6b.26)', () => {
  it('token limited to one receptionist gets 403 on another', async () => {
    const home = tempHome();
    createOperatorToken(home);
    const { token: studioToken } = createTokenRecord(home, {
      name: 'studio-read',
      scopes: ['read'],
      receptionists: ['studio'],
    });
    const operatorToken = readOperatorToken(home);

    const calledSlugs: string[] = [];
    const sluggedOp: AnyOperation = {
      name: 'example.inspect',
      description: 'Inspects one receptionist.',
      input: z.strictObject({ slug: z.string() }),
      output: z.strictObject({ slug: z.string() }),
      surfaces: { cli: true, api: true, mcp: true },
      slugArg: 'slug',
      scopes: ['read'],
      mutates: false,
      handler: async (_ctx, input: { slug: string }) => {
        calledSlugs.push(input.slug);
        return { slug: input.slug };
      },
    };

    const registry = createOperationRegistry([sluggedOp]);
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

    // Allowed receptionist succeeds.
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/example.inspect',
      headers: { ...bearer(studioToken.reveal()), 'content-type': 'application/json' },
      payload: JSON.stringify({ slug: 'studio' }),
    });
    expect(okRes.statusCode).toBe(200);
    expect(calledSlugs).toEqual(['studio']);

    // Another receptionist is refused with 403 forbidden and the handler never runs.
    const forbiddenRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/example.inspect',
      headers: { ...bearer(studioToken.reveal()), 'content-type': 'application/json' },
      payload: JSON.stringify({ slug: 'other' }),
    });
    expect(forbiddenRes.statusCode).toBe(403);
    expect(forbiddenRes.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
    expect(calledSlugs).toEqual(['studio']);
  });

  it('wrapper owns the check', async () => {
    const home = tempHome();
    let handlerRan = false;
    const sluggedOp: AnyOperation = {
      name: 'example.scoped',
      description: 'Scoped to one receptionist.',
      input: z.strictObject({ slug: z.string() }),
      output: z.strictObject({ ok: z.literal(true) }),
      surfaces: { cli: true, api: true, mcp: true },
      slugArg: 'slug',
      scopes: ['read'],
      mutates: false,
      handler: async () => {
        handlerRan = true;
        return { ok: true as const };
      },
    };

    const registry = createOperationRegistry([sluggedOp]);
    const services = {} as unknown as OperationServices;
    const ctx = createOperationContext({ home, services, via: 'api' });

    const bound = bindOperations(registry, {
      id: 'tok_1',
      scopes: ['read'],
      receptionists: ['studio'],
    });

    await expect(bound.invoke(ctx, 'example.scoped', { slug: 'other' })).rejects.toThrow(ForbiddenOperationError);
    expect(handlerRan).toBe(false);

    // Registering an operation that declares slugArg without the registry wrapper fails the build.
    const unwrappedRegistry: OperationRegistry = {
      operations: [sluggedOp],
      get: (name) => (name === sluggedOp.name ? sluggedOp : undefined),
      untrustedPaths: () => [],
      invoke: async () => ({ ok: true }),
    };
    expect(() => createApiPlugin(unwrappedRegistry, { home, services })).toThrow(
      /declares slugArg "slug" but is registered without the registry wrapper/,
    );
    expect(() => createMcpServer(unwrappedRegistry, { home, services })).toThrow(
      /declares slugArg "slug" but is registered without the registry wrapper/,
    );
  });

  it('every operation that takes a receptionist says which field names it', () => {
    const undeclared = operations.operations.filter(
      (op) => op.input instanceof z.ZodObject && 'slug' in op.input.shape && op.slugArg === undefined,
    );
    // These check it themselves: one creates the receptionist, the other takes the slug as an answer.
    expect(undeclared.map((op) => op.name).sort()).toEqual(['receptionist.add', 'wizard.next']);
  });
});
