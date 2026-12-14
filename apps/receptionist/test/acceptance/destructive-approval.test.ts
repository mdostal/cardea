// M5.99: what removes, restores, copies out or erases data waits for a person at the terminal. No entry
// of either exclusion list still says it is kept off a surface until approvals exist.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { onCleanup, settingsHome, snapshot } from '../settings/helpers.js';

const PHONE = '+12025550111';

describe('destructive operations (M5.99)', () => {
  it('destructive operations wait for the terminal', async () => {
    const h = await settingsHome({ services: () => cliServices() });
    const services = cliServices();
    expect((await h.run(['contacts', 'add', 'studio', '--name', 'Alex Example', '--phone', PHONE])).err).toBe('');
    const deps = { home: h.home, services };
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

    const calls: Record<string, Record<string, unknown>> = {
      'receptionist.remove': { slug: 'studio' },
      'receptionist.restore': { from: join(h.home, 'backups', 'one') },
      'receptionist.backup': { slug: 'studio', to: join(h.home, 'backups') },
      'contacts.forget': { slug: 'studio', phone: PHONE },
      'memory.export': { slug: 'studio', to: join(h.home, 'exports', 'all.jsonl') },
      'settings.set': { slug: 'studio', key: 'retention.contacts_days', value: '30' },
    };
    const before = { settings: await snapshot(h), files: readdirSync(join(h.home, 'receptionists', 'studio')).sort() };
    for (const [name, input] of Object.entries(calls)) {
      const post = async (payload: Record<string, unknown>) => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/operations/${name}`,
          headers: bearer(TOKEN),
          payload,
        });
        return { status: res.statusCode, body: res.json() };
      };
      const asked = await post(input);
      expect(asked.status, name).toBe(202);
      const { id } = asked.body.data.pending_approval;
      // No confirmation stands in for the person: the operation does not take the field, and the call is
      // refused whole rather than run; the one approval keeps waiting.
      const confirmed = await post({ ...input, confirmed: true });
      expect(confirmed.status, name).toBe(400);
      const viaMcp = JSON.parse((await mcp.callTool(name, input)).content[0]?.text ?? '{}');
      expect(viaMcp.data.pending_approval.id, name).toBe(id);
    }
    expect((await approvals.list()).map(({ operation }) => operation).sort()).toEqual(Object.keys(calls).sort());

    expect({ settings: await snapshot(h), files: readdirSync(join(h.home, 'receptionists', 'studio')).sort() }).toEqual(
      before,
    );
    expect(existsSync(join(h.home, 'backups'))).toBe(false);
    expect(existsSync(join(h.home, 'exports'))).toBe(false);
    expect((await h.run(['contacts', 'show', 'studio', '--phone', PHONE, '--json'])).out).toContain('Alex Example');
  });

  it('no exclusion waits for the approvals story', () => {
    const reasons = [
      ...COMMAND_EXCLUSIONS.map(({ command, reason }) => `${command}: ${reason}`),
      ...EXCLUSIONS.map((one) => `${one.name}: ${one.why_not_cli_or_api ?? ''} ${one.why_not_mcp ?? ''}`),
    ];
    expect(reasons.filter((one) => /f6b|until approvals|approvals (are|is) on/i.test(one))).toEqual([]);
    const destructive = /^(receptionist (remove|restore|backup)|contacts forget|memory export|retention run)/;
    expect(COMMAND_EXCLUSIONS.filter(({ command }) => destructive.test(command))).toEqual([]);
    for (const name of ['receptionist.remove', 'receptionist.restore', 'receptionist.backup', 'contacts.forget']) {
      expect(operations.get(name)?.surfaces, name).toEqual({ cli: true, api: true, mcp: true });
    }
  });
});
