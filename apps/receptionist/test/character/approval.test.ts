// S9.05: Given an import requested over the API or MCP, When it is made,
// Then it is a pending approval and the character is unchanged until `cardea approve`.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readInstalledCharacter } from '../../src/character/store.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { captureLogger } from '../http/support.js';

const TOKEN = 'character-approval-test-token';

const dirs: string[] = [];
function makeHome(): HomePath {
  const d = mkdtempSync(join(tmpdir(), 'cardea-char-approval-')) as HomePath;
  mkdirSync(join(d, 'receptionists'), { recursive: true });
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe('S9.05 character.import approval gate over API and MCP', () => {
  it('returns pending approval over the operator API and leaves character unchanged', async () => {
    const home = makeHome();
    const server = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home, services: {} as never }),
    });
    await server.ready();

    try {
      const response = await server.inject({
        method: 'POST',
        url: '/api/v1/operations/character.import',
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: { slug: 'front-desk', default: true },
      });

      expect(response.statusCode).toBe(202);
      const body = response.json() as { data: { pending_approval: { id: string; summary: string } } };
      expect(body.data.pending_approval.id).toBeTruthy();

      // Character must remain unchanged until approved in the terminal.
      expect(readInstalledCharacter(home, 'front-desk')).toBeNull();
    } finally {
      await server.close();
    }
  });

  it('declares character.import as approval required on MCP, except a Flayr pick into the library', async () => {
    const home = makeHome();
    const mcp = createMcpServer(operations, { home, services: {} as never }, { scope: 'full' });
    try {
      const op = mcp.operations.find((o) => o.name === 'character.import');
      expect(op).toBeDefined();
      const check = { home, services: {} as never };
      expect(await op?.approvalRequiredWhen?.({ slug: 'front-desk', default: true }, check)).toBe(true);
      expect(await op?.approvalRequiredWhen?.({ folder: '/srv/character' }, check)).toBe(true);
      // s20-flayr-pick-import, decision 6: a Flayr pick into the library is a confirmed operation.
      expect(await op?.approvalRequiredWhen?.({ flayr: 'two' }, check)).toBe(false);
    } finally {
      await mcp.close();
    }
  });
});
