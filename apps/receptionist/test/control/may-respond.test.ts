// B6b.8: `may_respond` can never be raised by `--yes`, an answers file, a non-TTY CLI,
// or an API or MCP call (with or without a `confirm` string). Over API and MCP it creates
// a pending approval only, taking effect only through `cardea approve <id>` at a terminal.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRegistry } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { settingsSetOperation } from '../../src/operations/ops/settings.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { loadAnswersFile } from '../../src/wizard/answers.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup } from '../store/fixtures.js';

async function mayRespondOf(h: Awaited<ReturnType<typeof settingsHome>>): Promise<boolean> {
  const stored = (await h.stored('studio')).document as { response_rules: { may_respond: boolean } };
  return stored.response_rules.may_respond;
}

describe('control/may-respond (B6b.8)', () => {
  it('yes flag, answers file and a confirm string cannot raise may_respond', async () => {
    const h = await settingsHome();
    expect(await mayRespondOf(h)).toBe(false);

    // 1. `--yes` flag on CLI is refused.
    const withYes = await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true', '--yes']);
    expect(withYes.code).toBe(1);
    expect(withYes.err).toMatch(/--yes does not apply/);
    expect(await mayRespondOf(h)).toBe(false);

    // 2. Non-TTY CLI without `--yes` is refused.
    const nonTty = await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true']);
    expect(nonTty.code).toBe(1);
    expect(await mayRespondOf(h)).toBe(false);

    // 3. Answers file setting `may_respond` or `response_rules.may_respond` is refused.
    const emptyReg = createRegistry({ capabilities: [], adapters: [] });
    const f1 = join(h.home, 'a1.yaml');
    writeFileSync(f1, 'slug: studio\nbrand: Example\nmay_respond: true\n');
    expect(() => loadAnswersFile(f1, emptyReg)).toThrow(/may_respond/);
    const f2 = join(h.home, 'a2.yaml');
    writeFileSync(f2, 'slug: studio\nbrand: Example\nresponse_rules:\n  may_respond: true\n');
    expect(() => loadAnswersFile(f2, emptyReg)).toThrow(/may_respond/);

    // 4. API call WITH the exact confirm string still cannot raise may_respond (only creates pending approval).
    const exactConfirm = settingsSetOperation.confirm?.describe({
      slug: 'studio' as never,
      key: 'response_rules.may_respond',
      value: 'true',
    });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never }),
    });
    await app.ready();
    const apiRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'response_rules.may_respond', value: 'true', confirm: exactConfirm },
    });
    expect(apiRes.statusCode).toBe(202);
    expect(await mayRespondOf(h)).toBe(false);
    await app.close();

    // 5. MCP call WITH the exact confirm string still cannot raise may_respond.
    const mcp = createMcpServer(operations, { home: h.home, services: h.service as never }, { scope: 'full' });
    const mcpRes = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'response_rules.may_respond',
      value: 'true',
      confirm: exactConfirm,
    });
    expect(mcpRes.isError).toBeFalsy();
    expect(await mayRespondOf(h)).toBe(false);
    await mcp.close();
  });

  it('api and mcp create a pending approval only', async () => {
    const h = await settingsHome();
    expect(await mayRespondOf(h)).toBe(false);

    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();

    // API call creates a pending approval; stored value stays false.
    const apiRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'response_rules.may_respond', value: 'true' },
    });
    expect(apiRes.statusCode).toBe(202);
    const body = apiRes.json() as { data: { pending_approval: { id: string; summary: string } } };
    const approvalId = body.data.pending_approval.id;
    expect(approvalId).toBeTruthy();
    expect(await mayRespondOf(h)).toBe(false);

    // MCP call deduplicates to the same pending approval; stored value still false.
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );
    const mcpRes = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'response_rules.may_respond',
      value: 'true',
    });
    expect(mcpRes.isError).toBeFalsy();
    const mcpBody = JSON.parse(mcpRes.content[0]?.text ?? '{}') as { data: { pending_approval: { id: string } } };
    expect(mcpBody.data.pending_approval.id).toBe(approvalId);
    expect(await mayRespondOf(h)).toBe(false);

    // Approving at the terminal applies the change and audits the approval.
    const approved = await approvals.approve(approvalId, 'operator-example');
    expect(approved.ok).toBe(true);
    expect(await mayRespondOf(h)).toBe(true);

    const sys = await openSystemStore(h.home);
    onCleanup(() => sys.close());
    const audit = await sys.listSystemAudit();
    expect(audit.some((row) => row.kind === 'approval_requested')).toBe(true);
    expect(audit.some((row) => row.kind === 'approval_applied')).toBe(true);

    await mcp.close();
    await app.close();
  });
});
