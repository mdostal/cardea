import { describe, expect, it, vi } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { createOperatorAddressService } from '../../src/operator-address/service.js';
import { systemStoreSettings } from '../../src/settings/operator-address.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { whereHome } from '../settings/where-harness.js';
import { onCleanup } from '../store/fixtures.js';
import { plainAnswers, request } from '../wizard/setup-support.js';

/** A home with one receptionist, its operator API and its MCP server, over the fake hosts. */
async function surfaces() {
  const h = whereHome();
  await h.services.initInstance(h.home, request(plainAnswers('studio')));
  const operatorAddress = createOperatorAddressService({
    store: systemStoreSettings,
    env: {},
    listener: () => {
      throw new Error('unexpected check');
    },
  });
  h.services.operatorAddress = operatorAddress;
  const deps = { home: h.home, services: h.services };
  const approvals = createTerminalApprovals({ ...deps, ops: operations });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { ...deps, approvals }),
  });
  await app.ready();
  onCleanup(() => app.close());
  const mcp = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
  onCleanup(() => mcp.close());
  const api = async (name: string, payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  return { operatorAddress, h, approvals, api, mcp };
}

describe('S12.10 an address change asked for over the API or MCP', () => {
  it.each(['api', 'mcp'] as const)('over %s creates only a pending approval', async (surface) => {
    const { operatorAddress, h, approvals, api, mcp } = await surfaces();
    const set = vi.spyOn(operatorAddress, 'set');
    const input = { provider: 'tailscale' };

    const body =
      surface === 'api'
        ? await api('operator_address.set', input).then((res) => {
            expect(res.status).toBe(202);
            return res.body;
          })
        : JSON.parse((await mcp.callTool('operator_address.set', input)).content[0]?.text ?? '{}');
    const { id } = body.data.pending_approval;
    expect(await approvals.list()).toMatchObject([
      { id, operation: 'operator_address.set', summary: expect.stringContaining('Tailscale') },
    ]);

    expect(await operatorAddress.get(h.home)).toMatchObject({ provider: 'none' });
    expect((await api('operator_address.set', { ...input, confirmed: true })).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });
});
