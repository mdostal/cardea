// The operator API and MCP (full scope) with terminal approvals over a settings home, and the person
// who approves, for the tests of the `a2a.peers` operations.
import { createApiPlugin } from '../../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../../src/control/mcp/server.js';
import { createOperatorServer } from '../../../src/http/operator.js';
import { operations } from '../../../src/operations/index.js';
import type { OperationServices } from '../../../src/operations/types.js';
import { bearer, captureLogger, TOKEN } from '../../http/support.js';
import type { SettingsHome } from '../../settings/helpers.js';
import { onCleanup } from '../../store/fixtures.js';

export async function surfacesOver(h: SettingsHome, more: Partial<OperationServices>) {
  const services = { ...h.service, ...more } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services, approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home: h.home, services, approvals }, { scope: 'full' });
  onCleanup(async () => {
    await mcp.close();
    await app.close();
  });
  return {
    services,
    mcp,
    /** Confirms what a command asks, and types `approve`. */
    person: {
      isTerminal: true,
      confirm: async () => true,
      ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
    },
    api: (operation: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload }),
  };
}
