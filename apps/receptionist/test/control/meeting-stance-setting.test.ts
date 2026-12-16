// PANT-2716: how the receptionist is in a meeting is a setting of each receptionist, `meetings.stance`
// (`meeting`, the default, or `screen`), with `meetings.deaf_notice_seconds` beside it. Both are one
// operation, `settings.set`, on every surface (D27): the CLI, the operator API and MCP.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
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
  it('default to taking part and a 90 second notice, and are set on the CLI, the API and MCP', async () => {
    const h = await settingsHome();
    expect(await meetingSettings(h)).toMatchObject({ stance: 'meeting', deaf_notice_seconds: 90 });

    // CLI: no confirmation is needed, and a wrong value is refused naming what is allowed.
    const wrong = await h.run(['settings', 'set', 'studio', 'meetings.stance', 'phone']);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/meeting or screen/);
    expect((await h.run(['settings', 'set', 'studio', 'meetings.stance', 'screen'])).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'meetings.deaf_notice_seconds', '0'])).code).toBe(0);
    expect(await meetingSettings(h)).toMatchObject({ stance: 'screen', deaf_notice_seconds: 0 });
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/meetings\.stance\s+screen/);

    // The operator API.
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never }),
    });
    await app.ready();
    const set = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'meetings.stance', value: 'meeting' },
    });
    expect(set.statusCode).toBe(200);
    expect(await meetingSettings(h)).toMatchObject({ stance: 'meeting' });
    await app.close();

    // MCP.
    const mcp = createMcpServer(operations, { home: h.home, services: h.service as never }, { scope: 'full' });
    const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key: 'meetings.stance', value: 'screen' });
    expect(viaMcp.isError).toBeFalsy();
    const seconds = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'meetings.deaf_notice_seconds',
      value: '45',
    });
    expect(seconds.isError).toBeFalsy();
    expect(await meetingSettings(h)).toMatchObject({ stance: 'screen', deaf_notice_seconds: 45 });
    await mcp.close();
  });
});
