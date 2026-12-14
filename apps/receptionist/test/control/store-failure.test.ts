import { expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { operationToMcpTool } from '../../src/control/mcp/tools.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import { openStore } from '../../src/store/sqlite.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';

const home = 'fixture' as HomePath;
const services = {} as OperationServices;

/** An operation whose write the database refuses, and one that fails for another reason. */
function failing(name: string, fail: () => Promise<never>): AnyOperation {
  return {
    name,
    description: 'Fails.',
    input: z.object({}).strict(),
    output: z.object({}).strict(),
    scopes: ['read'],
    mutates: false,
    surfaces: { cli: true, api: true, mcp: true },
    handler: fail,
  } as unknown as AnyOperation;
}

const registry = createOperationRegistry([
  failing('test.write', async () => {
    const store = await openStore(':memory:');
    try {
      await store.run('insert into private_table values (1)');
    } finally {
      await store.close();
    }
    throw new Error('not reached');
  }),
  failing('test.other', async () => {
    throw new Error('some other failure');
  }),
]);

it('a failed write is not called invalid input', async () => {
  const app = track(
    createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => RECEPTIONISTS },
      control: createApiPlugin(registry, { home, services }),
    }),
  );
  const call = (name: string) =>
    app.inject({ method: 'POST', url: `/api/v1/operations/${name}`, headers: bearer(TOKEN), payload: {} });
  const failed = await call('test.write');
  expect(failed.statusCode).toBe(500);
  expect(failed.json()).toEqual({ error: { code: 'internal_error', message: 'internal error' } });
  const other = await call('test.other');
  expect(other.statusCode).toBe(400);
  expect(other.json().error.code).toBe('invalid_input');

  for (const [name, code] of [
    ['test.write', 'internal_error'],
    ['test.other', 'invalid_input'],
  ] as const) {
    const op = registry.operations.find((o) => o.name === name) as AnyOperation;
    const result = await operationToMcpTool(op, registry, { home, services }, new Set(['read'])).handler({});
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text as string;
    expect(JSON.parse(text).error.code).toBe(code);
    expect(text).not.toContain('private_table');
  }
});
