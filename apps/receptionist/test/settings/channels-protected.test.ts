// C4.18: nothing gets around the approvals of channels plan 4.9 through `settings.set`. `channels` is
// not a settable key on any surface; `notices.include_summary` is a protected key: a pending approval
// over the API and MCP, a person at the CLI prompt otherwise.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { OS_USER, settingsHome, snapshot } from './helpers.js';

const notSettable = /^channels is not a setting that can be set; choose one of: /;
const includeSummary = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  ((await h.stored('studio')).document as { notices?: { include_summary: boolean } }).notices?.include_summary;

describe('C4.18 settings: channels and notices.include_summary are not set around an approval', () => {
  it('no path around the approval', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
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
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );
    const api = (key: string, value: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.set',
        headers: bearer(TOKEN),
        payload: { slug: 'studio', key, value },
      });
    const channelsValue = 'channel.test-chat';

    // `channels`: refused with the existing message on the CLI (with and without --yes), the API and MCP.
    for (const argv of [
      ['settings', 'set', 'studio', 'channels', channelsValue],
      ['settings', 'set', 'studio', 'channels', channelsValue, '--yes'],
    ]) {
      const result = await h.run(argv, { confirm: async () => true });
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.err.replace(/^error: /, '')).toMatch(notSettable);
    }
    const viaApi = await api('channels', channelsValue);
    expect(viaApi.statusCode).toBeGreaterThanOrEqual(400);
    expect(viaApi.body).toMatch(/channels is not a setting that can be set/);
    const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key: 'channels', value: channelsValue });
    expect(viaMcp.isError).toBe(true);
    expect(viaMcp.content[0]?.text).toMatch(/channels is not a setting that can be set/);
    expect(await snapshot(h)).toEqual(before);

    // `notices.include_summary`: a script cannot change it, with or without --yes.
    const refusal = /A person must confirm this in an interactive terminal; --yes does not apply\.\n$/;
    for (const argv of [
      ['settings', 'set', 'studio', 'notices.include_brief', 'true', '--yes'],
      ['settings', 'set', 'studio', 'notices.include_summary', 'true'],
      ['settings', 'set', 'studio', 'notices.include_summary', 'true', '--yes'],
    ]) {
      const result = await h.run(argv);
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.err, argv.join(' ')).toMatch(refusal);
    }
    // Over the API and MCP only a pending approval exists, the same one.
    const pending = await api('notices.include_summary', 'true');
    expect(pending.statusCode).toBe(202);
    const approvalId = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    const viaMcpPending = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'notices.include_summary',
      value: 'true',
    });
    expect(viaMcpPending.isError).toBeFalsy();
    const mcpBody = JSON.parse(viaMcpPending.content[0]?.text ?? '{}') as {
      data: { pending_approval: { id: string } };
    };
    expect(mcpBody.data.pending_approval.id).toBe(approvalId);
    expect(await includeSummary(h)).toBeUndefined();
    expect(await snapshot(h)).toEqual(before);

    // A person answering the CLI prompt changes it, and the change is audited with from and to.
    const asked: string[] = [];
    const set = await h.run(['settings', 'set', 'studio', 'notices.include_summary', 'true'], {
      confirm: async (description) => {
        asked.push(description);
        return true;
      },
    });
    expect(set.code).toBe(0);
    expect(asked).toEqual([
      "Change whether notices to the operator's own chat channels carry the caller's text; that text then goes to the chat provider. Receptionist: studio.",
    ]);
    expect(await includeSummary(h)).toBe(true);
    expect((await h.audit('studio')).filter((row) => row.seeded === null)).toEqual([
      {
        kind: 'settings_changed',
        actor: 'operator',
        setting_key: 'notices.include_summary',
        from_value: 'false',
        to_value: 'true',
        surface: 'cli',
        os_user: OS_USER,
        confirmed_via: 'prompt',
        seeded: null,
      },
    ]);

    await mcp.close();
    await app.close();
  });
});
