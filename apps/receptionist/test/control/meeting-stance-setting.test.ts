// PANT-2716: how the receptionist is in a meeting is a setting of each receptionist, `meetings.stance`
// (`auto`, the default, `host`, `meeting` or `screen`), with `meetings.deaf_notice_seconds` beside it. Both are one
// operation, `settings.set`, on every surface (D27): the CLI, the operator API and MCP. The stance picks
// which fixed rules text a meeting runs under, so it is protected (D41): only a person at the terminal
// prompt changes it, and the API and MCP only create a pending approval.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';

async function meetingSettings(h: Awaited<ReturnType<typeof settingsHome>>) {
  return meetingsOf((await h.stored('studio')).document as SettingsDocument);
}

describe('meetings.stance and meetings.deaf_notice_seconds (PANT-2716)', () => {
  it('default to deciding it for each meeting and a 90 second notice, and are set on the CLI, the API and MCP', async () => {
    const h = await settingsHome();
    expect(await meetingSettings(h)).toMatchObject({ stance: 'auto', deaf_notice_seconds: 90 });
    const yes = { confirm: async () => true };

    // CLI: a wrong value is refused naming what is allowed; the stance needs the prompt, the notice does not.
    const wrong = await h.run(['settings', 'set', 'studio', 'meetings.stance', 'phone'], yes);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/auto, host, meeting, screen/);
    const scripted = await h.run(['settings', 'set', 'studio', 'meetings.stance', 'screen', '--yes']);
    expect(scripted.code).toBe(1);
    expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    expect((await h.run(['settings', 'set', 'studio', 'meetings.stance', 'screen'], yes)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'meetings.deaf_notice_seconds', '0'])).code).toBe(0);
    expect(await meetingSettings(h)).toMatchObject({ stance: 'screen', deaf_notice_seconds: 0 });
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/meetings\.stance\s+screen/);

    // The operator API: the stance waits for approval at the terminal.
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
    const set = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'meetings.stance', value: 'meeting' },
    });
    expect(set.statusCode).toBe(202);
    expect(set.json()).toMatchObject({ data: { pending_approval: { id: expect.any(String) } } });
    expect(await meetingSettings(h)).toMatchObject({ stance: 'screen' });
    await app.close();

    // MCP: the same for the stance; the notice is set directly.
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );
    const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key: 'meetings.stance', value: 'meeting' });
    expect(JSON.parse(viaMcp.content[0]?.text ?? '{}')).toMatchObject({
      data: { pending_approval: { id: expect.any(String) } },
    });
    const seconds = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'meetings.deaf_notice_seconds',
      value: '45',
    });
    expect(seconds.isError).toBeFalsy();
    expect(await meetingSettings(h)).toMatchObject({ stance: 'screen', deaf_notice_seconds: 45 });

    // Only quieter, for all its meetings: straight through on every surface (PANT-4301). Speaking again waits.
    for (const [key, value] of [
      ['meetings.answer_to_name', 'false'],
      ['meetings.stance', 'notes'],
    ]) {
      const quieter = await mcp.callTool('settings.set', { slug: 'studio', key, value });
      expect(quieter.isError, key).toBeFalsy();
      expect(quieter.content[0]?.text, key).not.toContain('pending_approval');
    }
    expect(await meetingSettings(h)).toMatchObject({ stance: 'notes', answer_to_name: false });
    const louder = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'meetings.answer_to_name',
      value: 'true',
    });
    expect(louder.content[0]?.text).toContain('pending_approval');
    await h.run(['settings', 'set', 'studio', 'meetings.stance', 'meeting'], yes);
    expect((await h.run(['settings', 'set', 'studio', 'meetings.stance', 'notes'])).code).toBe(0);
    expect(await meetingSettings(h)).toMatchObject({ stance: 'notes', answer_to_name: false });
    await mcp.close();
  });
});
