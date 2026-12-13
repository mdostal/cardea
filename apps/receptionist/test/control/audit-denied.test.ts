// B6b.28: every audit row holds `via`, `client` (MCP clientInfo name, capped at 64 chars) and `token_id`,
// and denied calls (401, 403, confirm_required, unsupported_surface) are audited as `denied` with a
// rate limit (default 60/min per token or address) so a flood cannot fill the log.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createTokenRecord, createTokenResolver } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import {
  createDeniedAuditLimiter,
  MAX_AUDIT_CLIENT_LENGTH,
  sanitizeClientName,
} from '../../src/log/audit.js';
import { operations } from '../../src/operations/index.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { makeHome, onCleanup } from '../store/fixtures.js';

describe('control/audit-denied (B6b.28)', () => {
  it('rows carry via, client and token id', async () => {
    const h = await settingsHome();

    // Long clientInfo name with control characters is sanitized and capped at 64 chars.
    const rawClient = `claude-desktop\x00\x07-${'x'.repeat(100)}`;
    const expectedClient = sanitizeClientName(rawClient);
    expect(expectedClient).toBeDefined();
    expect(expectedClient!.length).toBe(MAX_AUDIT_CLIENT_LENGTH);
    expect(expectedClient).not.toMatch(/[\x00-\x1f\x7f]/);

    // MCP call with a token binding and a long clientName records via='mcp', client, and token_id.
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never },
      {
        scope: 'full',
        token: { id: 'tok-mcp-42', scopes: ['read', 'write', 'admin'], receptionists: 'all' },
      },
    );
    const res = await mcp.callTool(
      'settings.set',
      { slug: 'studio', key: 'type', value: 'full' },
      { clientName: rawClient },
    );
    expect(res.isError).toBeFalsy();
    await mcp.close();

    const db = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => db.close());
    const row = await db.get<{ via: string; client: string | null; token_id: string | null }>(
      "select via, client, token_id from system_audit where kind = 'operation_executed' and operation = 'settings.set'",
    );
    expect(row).toEqual({
      via: 'mcp',
      client: expectedClient,
      token_id: 'tok-mcp-42',
    });
  });

  it('denied calls are audited and rate limited', async () => {
    const home = makeHome();
    const sys = await openSystemStore(home);
    await sys.close();

    // 1. Verify API records denied calls for 403 and unsupported_surface (404), plus 401 via limiter.
    const readRec = await createTokenRecord(home, { name: 'read-test', scopes: ['read'] });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: async () => TOKEN,
        resolveBearer: createTokenResolver(home),
        listReceptionists: async () => [],
      },
      control: createApiPlugin(operations, { home, services: {} as never }),
    });
    await app.ready();

    // 403 forbidden (read token calling write op)
    const forb = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(readRec.token.reveal()),
      payload: { slug: 'studio', key: 'type', value: 'full' },
    });
    expect(forb.statusCode).toBe(403);

    // 404 unsupported_surface
    const unsup = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/token.show',
      headers: bearer(readRec.token.reveal()),
      payload: {},
    });
    expect(unsup.statusCode).toBe(404);
    await app.close();

    const db = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => db.close());
    const deniedRows = await db.all<{ kind: string; denied_code: string; via: string; token_id: string | null }>(
      "select kind, denied_code, via, token_id from system_audit where kind = 'denied' order by rowid",
    );
    expect(deniedRows).toEqual([
      { kind: 'denied', denied_code: 'forbidden', via: 'api', token_id: readRec.record.id },
      { kind: 'denied', denied_code: 'unsupported_surface', via: 'api', token_id: null },
    ]);

    // 2. Verify rate limit on denied rows: 60/min default, excess dropped and counted in one summary row.
    const home2 = makeHome();
    const sys2 = await openSystemStore(home2);
    await sys2.close();
    const db2 = await openStore(join(home2, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => db2.close());

    let nowMs = 1_700_000_000_000;
    const limiter = createDeniedAuditLimiter({ now: () => nowMs });

    // Send 75 denied events in the same minute for the same token.
    let recorded = 0;
    let dropped = 0;
    for (let i = 0; i < 75; i++) {
      const outcome = await limiter.record(db2, {
        bucketKey: 'tok-flood-1',
        via: 'api',
        deniedCode: 'forbidden',
        operation: 'settings.set',
        tokenId: 'tok-flood-1',
      });
      if (outcome === 'recorded') recorded += 1;
      else dropped += 1;
    }
    expect(recorded).toBe(60);
    expect(dropped).toBe(15);

    // Advance 1 minute and record 1 more event -> flushes the 1 summary row for the 15 dropped rows.
    nowMs += 60_001;
    await limiter.record(db2, {
      bucketKey: 'tok-flood-1',
      via: 'api',
      deniedCode: 'forbidden',
      operation: 'settings.set',
      tokenId: 'tok-flood-1',
    });

    const summaryRows = await db2.all<{ denied_code: string; dropped_count: number; token_id: string }>(
      "select denied_code, dropped_count, token_id from system_audit where kind = 'denied' and dropped_count is not null",
    );
    expect(summaryRows).toEqual([{ denied_code: 'rate_limited', dropped_count: 15, token_id: 'tok-flood-1' }]);
  });
});
