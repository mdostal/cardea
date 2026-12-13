import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  createOperatorToken,
  createTokenResolver,
  readOperatorToken,
  readTokenRecord,
  revokeTokenRecord,
  rotateScopedToken,
} from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { runTokenShow } from '../../src/operations/interactive/token-show.js';
import type { OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, track } from '../http/support.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function startServer(home: HomePath) {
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
  return app;
}

describe('R0.5 / R0.7 read and mcp token records (B6b.27)', () => {
  it('mcp token rotates alone and without restart', async () => {
    const home = tempDir('cardea-mcp-tok-') as HomePath;
    createOperatorToken(home);
    rotateScopedToken(home, 'read');
    rotateScopedToken(home, 'mcp');

    const readBefore = readTokenRecord(home, 'read').reveal();
    const mcpBefore = readTokenRecord(home, 'mcp').reveal();
    const opBefore = readOperatorToken(home).reveal();
    expect(mcpBefore).not.toBe(readBefore);
    expect(mcpBefore).not.toBe(opBefore);

    const app = await startServer(home);

    const initial = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(mcpBefore), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(initial.statusCode).toBe(200);

    // Rotate mcp alone: read and operator tokens are untouched; running server picks up the change without restart.
    rotateScopedToken(home, 'mcp');
    const mcpAfter = readTokenRecord(home, 'mcp').reveal();
    expect(mcpAfter).not.toBe(mcpBefore);
    expect(readTokenRecord(home, 'read').reveal()).toBe(readBefore);
    expect(readOperatorToken(home).reveal()).toBe(opBefore);

    const oldMcpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(mcpBefore), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(oldMcpRes.statusCode).toBe(401);

    const newMcpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(mcpAfter), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(newMcpRes.statusCode).toBe(200);

    // Revoking mcp leaves read and operator tokens working.
    expect(revokeTokenRecord(home, 'mcp')).toBe(true);
    const revokedMcpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(mcpAfter), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(revokedMcpRes.statusCode).toBe(401);

    const readStillOk = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(readBefore), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(readStillOk.statusCode).toBe(200);
  });

  it('read token rotate takes effect without restart', async () => {
    const home = tempDir('cardea-read-tok-') as HomePath;
    createOperatorToken(home);
    rotateScopedToken(home, 'read');
    const readBefore = readTokenRecord(home, 'read').reveal();

    const app = await startServer(home);

    const beforeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(readBefore), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(beforeRes.statusCode).toBe(200);

    // Rotate read token while server is running.
    rotateScopedToken(home, 'read');
    const readAfter = readTokenRecord(home, 'read').reveal();
    expect(readAfter).not.toBe(readBefore);

    const oldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(readBefore), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(oldRes.statusCode).toBe(401);

    const newRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(readAfter), 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(newRes.statusCode).toBe(200);

    // Header file for read token is mode 0600 and holds the current token.
    const headerPath = join(tempDir('cardea-hdr-'), 'read.hdr');
    let stdout = '';
    await runTokenShow(
      { home, scope: 'read', headerFile: headerPath },
      {
        env: {},
        isTerminal: false,
        write: (t) => {
          stdout += t;
        },
      },
    );
    expect(statSync(headerPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(headerPath, 'utf8')).toBe(`Authorization: Bearer ${readAfter}\n`);
    expect(stdout).not.toContain(readAfter);
  });

  it('token show never prints on a non-terminal', async () => {
    const home = tempDir('cardea-notty-') as HomePath;
    createOperatorToken(home);
    rotateScopedToken(home, 'read');
    rotateScopedToken(home, 'mcp');

    for (const scope of [undefined, 'operator', 'read', 'mcp'] as const) {
      let stdout = '';
      await expect(
        runTokenShow(
          { home, ...(scope !== undefined ? { scope } : {}) },
          {
            env: {},
            isTerminal: false,
            write: (t) => {
              stdout += t;
            },
          },
        ),
      ).rejects.toThrow(/not a terminal/);
      expect(stdout).toBe('');
    }
  });
});
