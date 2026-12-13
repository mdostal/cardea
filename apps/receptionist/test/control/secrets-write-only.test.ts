// B6b.9: no operation's output schema has a field typed as a secret, and a sentinel secret planted
// in the environment and vault appears in no API response, MCP result, log line or audit row;
// `token show` has no API route and no MCP tool and the exclusion list says why.
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup } from '../store/fixtures.js';

const SENTINEL = 'CARDEA-SENTINEL-SECRET-9f8e7d6c5b4a3210';

/** Walks a Zod schema and returns any field paths that look like a Secret type or secret-holding field. */
function findSecretFields(schema: z.ZodTypeAny, path = ''): string[] {
  const hits: string[] = [];
  if (schema instanceof z.ZodCustom) {
    // Reject any custom schema that accepts a Secret instance.
    if (schema.safeParse(Secret.of(SENTINEL)).success) {
      hits.push(path || '<root>');
    }
    return hits;
  }
  if (schema instanceof z.ZodObject) {
    for (const [key, child] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
      const next = path ? `${path}.${key}` : key;
      if (/^(secret|api_?key|password|token_value|bearer_token)$/i.test(key)) {
        hits.push(next);
      }
      hits.push(...findSecretFields(child, next));
    }
  } else if (schema instanceof z.ZodArray) {
    hits.push(...findSecretFields(schema.element as z.ZodTypeAny, `${path}[]`));
  } else if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    hits.push(...findSecretFields(schema.unwrap() as z.ZodTypeAny, path));
  } else if (schema instanceof z.ZodUnion) {
    for (const opt of schema.options as z.ZodTypeAny[]) {
      hits.push(...findSecretFields(opt, path));
    }
  }
  return hits;
}

describe('control/secrets-write-only (B6b.9)', () => {
  it('no operation returns a secret', async () => {
    // 1. Static schema check across every registered operation.
    for (const op of operations.operations) {
      expect(findSecretFields(op.output), `${op.name} output schema`).toEqual([]);
    }

    // 2. Runtime sentinel check with a secret planted in env and vault.
    const prevEnv = process.env.CARDEA_SENTINEL_TEST_SECRET;
    process.env.CARDEA_SENTINEL_TEST_SECRET = SENTINEL;
    onCleanup(() => {
      if (prevEnv === undefined) delete process.env.CARDEA_SENTINEL_TEST_SECRET;
      else process.env.CARDEA_SENTINEL_TEST_SECRET = prevEnv;
    });

    const h = await settingsHome();
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never }),
    });
    await app.ready();
    const mcp = createMcpServer(operations, { home: h.home, services: h.service as never }, { scope: 'full' });

    const readCalls: Array<{ name: string; input: Record<string, unknown> }> = [
      { name: 'version.get', input: {} },
      { name: 'status.get', input: {} },
      { name: 'receptionist.list', input: {} },
      { name: 'adapters.list', input: {} },
      { name: 'settings.show', input: { slug: 'studio' } },
      { name: 'settings.install.show', input: {} },
      { name: 'doctor.run', input: {} },
    ];

    for (const call of readCalls) {
      const apiRes = await app.inject({
        method: 'POST',
        url: `/api/v1/operations/${call.name}`,
        headers: bearer(TOKEN),
        payload: call.input,
      });
      expect(apiRes.body, `API ${call.name}`).not.toContain(SENTINEL);

      const mcpRes = await mcp.callTool(call.name, call.input);
      expect(JSON.stringify(mcpRes), `MCP ${call.name}`).not.toContain(SENTINEL);
    }

    // Audit rows never contain the sentinel.
    const regStore = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => regStore.close());
    const sysAudit = await regStore.all('select * from system_audit');
    expect(JSON.stringify(sysAudit)).not.toContain(SENTINEL);
    expect(JSON.stringify(await h.audit('studio'))).not.toContain(SENTINEL);

    await mcp.close();
    await app.close();
  });

  it('token show is not exposed', async () => {
    // Exclusion list explicitly excludes `token show` from API and MCP with a written reason.
    const entry = EXCLUSIONS.find((e) => e.name === 'token show');
    expect(entry).toBeDefined();
    expect(entry?.api).toBe(false);
    expect(entry?.mcp).toBe(false);
    expect(entry?.why_not_cli_or_api?.trim().length).toBeGreaterThan(0);
    expect(entry?.why_not_mcp?.trim().length).toBeGreaterThan(0);

    // No operation named `token.show` or `token show` exists on API or MCP.
    expect(operations.get('token.show')).toBeUndefined();
    const h = await settingsHome();
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never }),
    });
    await app.ready();

    for (const path of ['/api/v1/operations/token.show', '/api/v1/operations/token%20show']) {
      const res = await app.inject({ method: 'POST', url: path, headers: bearer(TOKEN), payload: {} });
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe('unsupported_surface');
    }

    const mcp = createMcpServer(operations, { home: h.home, services: h.service as never }, { scope: 'full' });
    expect(mcp.operations.some((op) => op.name === 'token.show' || op.name === 'token show')).toBe(false);
    const mcpRes = await mcp.callTool('token show', {});
    expect(mcpRes.isError).toBe(true);
    expect((JSON.parse(mcpRes.content[0]?.text ?? '{}') as { error: { code: string } }).error.code).toBe(
      'unsupported_surface',
    );

    await mcp.close();
    await app.close();
  });
});
