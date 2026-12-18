import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { APPROVAL_TTL_MS, createApprovalStore, newApprovalId } from '../../src/control/approvals/store.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';

const dirs: string[] = [];

function makeTempHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-approvals-'));
  dirs.push(dir);
  return dir as HomePath;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function initRegistryDb(home: HomePath) {
  const store = await openStore(join(home, INSTANCE_DB), {
    applicationId: REGISTRY_APPLICATION_ID,
  });
  await migrate(store, REGISTRY_MIGRATIONS);
  return store;
}

function makeStubServices() {
  const setInstallSetting = vi.fn(async (_home: HomePath, input: { key: string; value: string }) => ({
    ok: true as const,
    setting: input.key,
    changed: true,
  }));
  const rotateOperatorToken = vi.fn(async () => ({ tokenId: 'tok_new_123' }));
  return {
    services: {
      setInstallSetting,
      rotateOperatorToken,
    } as unknown as OperationServices,
    setInstallSetting,
    rotateOperatorToken,
  };
}

describe('R0.5, R0.15, R0.18 terminal-only approvals', () => {
  it('api and mcp calls create a pending approval and change nothing', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services, setInstallSetting } = makeStubServices();
    const approvalStore = createApprovalStore(store);
    const approvals = createTerminalApprovals({ home, ops: operations, services, store: approvalStore });

    // API call with valid operator token
    const app = Fastify();
    registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
    await app.register(createApiPlugin(operations, { home, services, approvals }));

    const apiRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.install.set',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      payload: { key: 'public_base_url', value: 'https://example.com' },
    });
    expect(apiRes.statusCode).toBe(202);
    const apiBody = apiRes.json();
    expect(apiBody.untrusted).toEqual({});
    expect(apiBody.data.pending_approval.id).toBeTypeOf('string');
    expect(apiBody.data.pending_approval.summary).toContain('settings.install.set');
    expect(apiBody.data.pending_approval.expires_at).toBeTypeOf('string');
    expect(setInstallSetting).not.toHaveBeenCalled();

    // MCP call with full scope
    const mcp = createMcpServer(operations, { home, services, approvals }, { scope: 'full' });
    const mcpRes = await mcp.callTool('settings.install.set', {
      key: 'public_base_url',
      value: 'https://other.example.com',
    });
    expect(mcpRes.isError).toBeUndefined();
    const mcpBody = JSON.parse(mcpRes.content[0]?.text ?? '{}');
    expect(mcpBody.data.pending_approval.id).toBeTypeOf('string');
    expect(setInstallSetting).not.toHaveBeenCalled();

    // Audited with surface
    const auditRows = await store.all<{ kind: string; operation: string; requesting_surface: string }>(
      "select kind, operation, requesting_surface from system_audit where kind = 'approval_requested' order by rowid asc",
    );
    expect(auditRows.map((r) => r.requesting_surface)).toEqual(['api', 'mcp']);

    await app.close();
    await store.close();
  });

  it('echoing a confirm string does not approve', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services, rotateOperatorToken } = makeStubServices();
    const approvalStore = createApprovalStore(store);
    const approvals = createTerminalApprovals({ home, ops: operations, services, store: approvalStore });

    const app = Fastify();
    registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
    await app.register(createApiPlugin(operations, { home, services, approvals }));

    // Even with the exact confirm sentence, token.rotate creates a pending approval and never runs.
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/token.rotate',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      payload: { confirm: 'rotate the operator token' },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().data.pending_approval.id).toBeTypeOf('string');
    expect(rotateOperatorToken).not.toHaveBeenCalled();

    await app.close();
    await store.close();
  });

  it('duplicate request reuses the pending id', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services } = makeStubServices();
    const approvalStore = createApprovalStore(store);
    const approvals = createTerminalApprovals({ home, ops: operations, services, store: approvalStore });

    const first = await approvals.request({
      operation: 'settings.install.set',
      input: { key: 'public_base_url', value: 'https://example.com' },
      summary: 'Set public_base_url',
      surface: 'api',
    });
    const second = await approvals.request({
      operation: 'settings.install.set',
      input: { value: 'https://example.com', key: 'public_base_url' },
      summary: 'Set public_base_url',
      surface: 'mcp',
    });
    expect(second.id).toBe(first.id);
    expect((await approvals.list()).length).toBe(1);

    await store.close();
  });

  it('approve needs a terminal', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services } = makeStubServices();
    const approvalStore = createApprovalStore(store);
    const pending = await approvalStore.request({
      operation: 'settings.install.set',
      input: { key: 'public_base_url', value: 'https://example.com' },
      summary: 'Set public_base_url',
      surface: 'api',
    });
    await store.close();

    let stderr = '';
    let exitCode = 0;
    const runtime: CliRuntime = {
      registry: operations,
      services,
      env: { CARDEA_HOME: home },
      stdout() {},
      stderr(text) {
        stderr += text;
      },
      setExitCode(code) {
        exitCode = code;
      },
      isTerminal: false,
    };

    const program = createProgram(runtime);
    await program.parseAsync(['node', 'cardea', 'approve', pending.id]);
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/terminal|TTY/i);
  });

  it('an approval id never starts with a dash, which the command line would read as an option', () => {
    const dash = Buffer.alloc(16, 0xfb); // '-' is the base64url digit 62.
    const plain = Buffer.alloc(16, 1);
    expect(dash.toString('base64url')).toMatch(/^-/);
    const draws = [dash, dash, plain];
    expect(newApprovalId(() => draws.shift() as Buffer)).toBe(plain.toString('base64url'));
    expect(draws).toEqual([]);
    for (let i = 0; i < 2000; i += 1) expect(newApprovalId()).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]{21}$/);
  });

  it('an id stored before that rule is still accepted after --', async () => {
    const home = makeTempHome();
    await (await initRegistryDb(home)).close();
    let stderr = '';
    const program = createProgram({
      registry: operations,
      services: makeStubServices().services,
      env: { CARDEA_HOME: home },
      stdout() {},
      stderr(text) {
        stderr += text;
      },
      setExitCode() {},
      isTerminal: false,
    });
    await program.parseAsync(['node', 'cardea', 'approve', '--', `-${'a'.repeat(21)}`]);
    expect(stderr).toMatch(/terminal|TTY/i);
  });

  it('approval applies once and is audited', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services, setInstallSetting } = makeStubServices();
    const approvalStore = createApprovalStore(store);
    const approvals = createTerminalApprovals({ home, ops: operations, services, store: approvalStore });

    const pending = await approvals.request({
      operation: 'settings.install.set',
      input: { key: 'public_base_url', value: 'https://example.com' },
      summary: 'Set public_base_url',
      surface: 'mcp',
    });

    // First approval applies the exact stored input
    const first = await approvals.approve(pending.id, 'alice');
    expect(first.ok).toBe(true);
    expect(setInstallSetting).toHaveBeenCalledTimes(1);
    expect(setInstallSetting).toHaveBeenCalledWith(
      home,
      { key: 'public_base_url', value: 'https://example.com' },
      expect.objectContaining({ via: 'cli', confirmedVia: 'prompt' }),
    );

    // Second approval is refused
    const second = await approvals.approve(pending.id, 'alice');
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe('already_applied');
    expect(setInstallSetting).toHaveBeenCalledTimes(1);

    // Audited with requesting surface and approver
    const applied = await store.get<{ operation: string; requesting_surface: string; approver: string }>(
      "select operation, requesting_surface, approver from system_audit where kind = 'approval_applied' and approval_id = ?",
      [pending.id],
    );
    expect(applied).toEqual({
      operation: 'settings.install.set',
      requesting_surface: 'mcp',
      approver: 'alice',
    });

    await store.close();
  });

  it('expired approval is refused', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const { services, setInstallSetting } = makeStubServices();
    let clock = 1_700_000_000_000;
    const approvalStore = createApprovalStore(store, () => clock);
    const approvals = createTerminalApprovals({
      home,
      ops: operations,
      services,
      store: approvalStore,
      now: () => clock,
    });

    const pending = await approvals.request({
      operation: 'settings.install.set',
      input: { key: 'public_base_url', value: 'https://example.com' },
      summary: 'Set public_base_url',
      surface: 'api',
    });

    // Advance past 15-minute expiry
    clock += APPROVAL_TTL_MS + 1;
    const result = await approvals.approve(pending.id, 'alice');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('expired');
    expect(setInstallSetting).not.toHaveBeenCalled();

    await store.close();
  });

  it('approvals port has one implementation', () => {
    const approvalsDir = join(import.meta.dirname, '../../src/control/approvals');
    const files = readdirSync(approvalsDir).filter((f) => f.endsWith('.ts'));
    const implementers = files.filter((f) => {
      if (f === 'port.ts') return false;
      const content = readFileSync(join(approvalsDir, f), 'utf8');
      return /\):\s*ApprovalsPort\b|implements\s+ApprovalsPort\b/.test(content);
    });
    expect(implementers).toEqual(['terminal.ts']);
  });

  it('migration 0005_approvals upgrades an existing registry in place and re-run is a no-op', async () => {
    const home = makeTempHome();
    const store = await initRegistryDb(home);
    const secondRun = await migrate(store, REGISTRY_MIGRATIONS);
    expect(secondRun.applied).toEqual([]);
    const table = await store.get<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name = 'approvals'",
    );
    expect(table?.name).toBe('approvals');
    await store.close();
  });
});

it('queues scenario contents over API and MCP without applying or disclosing them', async () => {
  const home = makeTempHome();
  const store = await initRegistryDb(home);
  const { services } = makeStubServices();
  const approvals = createTerminalApprovals({ home, ops: operations, services, store: createApprovalStore(store) });
  const app = Fastify();
  try {
    registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
    await app.register(createApiPlugin(operations, { home, services, approvals }));
    const post = (scenario: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/operations/scenario.apply',
        headers: { authorization: 'Bearer test-token' },
        payload: { scenario },
      });
    const scenario = 'brand: Example\nreceptionists: [{slug: front, levels: [public]}]';
    const res = await post(scenario);
    expect(res.statusCode).toBe(202);
    expect(res.json().data.pending_approval.id).toBeTypeOf('string');
    expect(res.body).not.toContain('Example');
    expect((await post(scenario.replace('public', 'missing'))).statusCode).toBe(400);
    const mcp = createMcpServer(operations, { home, services, approvals }, { scope: 'full' });
    const result = await mcp.callTool('scenario.apply', { scenario: scenario.replace('front', 'second') });
    expect(JSON.parse(result.content[0]?.text ?? '{}').data.pending_approval.id).toBeTypeOf('string');
    expect((await approvals.list()).map((row) => row.surface).sort()).toEqual(['api', 'mcp']);
  } finally {
    await app.close();
    await store.close();
  }
});
