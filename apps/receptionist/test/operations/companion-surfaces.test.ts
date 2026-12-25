// s18-sit-in, S18.05 (D27): `meetings.companion` and its status are one operation each on the CLI, the operator
// API and MCP, with nothing excluded; switching it over MCP asks for the confirmation and is audited like the
// same change from the terminal or the API. Invented meetings only.
import { afterEach, describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { SLUG } from '../support/fake-providers.js';
import { type MeetingsHome, meetingsHome, person } from './meetings-home.js';

const OPS = ['meetings.companion', 'meetings.companion.status'] as const;

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const mcpData = (result: { content: { text?: string }[] }) =>
  JSON.parse((result.content[0]?.text ?? '').replace(/^[^{]*/, '')).data;

describe('meetings.companion on every surface (S18.05, D27)', () => {
  it('is on the CLI, the API and MCP with nothing excluded', async () => {
    h = await meetingsHome();
    for (const name of OPS) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
      expect(JSON.stringify(EXCLUSIONS)).not.toContain(`'${name}'`);
      expect(JSON.stringify(EXCLUSIONS)).not.toContain(`"${name}"`);
    }
    expect(operations.get('meetings.companion')).toMatchObject({ mutates: true, scopes: ['write'] });
    expect(operations.get('meetings.companion.status')).toMatchObject({ mutates: false, scopes: ['read'] });
    const onMcp = h.mcp.operations.map((op) => op.name);
    for (const name of OPS) expect(onMcp).toContain(name);
  });

  it('set over MCP is an audited operation, as from the terminal and the API', async () => {
    h = await meetingsHome();
    const id = await h.hold();
    const status = async () => (await h?.api('meetings.companion.status', { slug: SLUG, id }))?.body.data;
    expect(await status()).toEqual({ id, companion: 'off', source: 'default', room: 'voice' });

    // MCP: switching on asks for the confirmation first and changes nothing until it is sent.
    const asked = await h.mcp.callTool('meetings.companion', { slug: SLUG, id, companion: 'on' });
    expect(asked.isError).toBe(true);
    const text = asked.content[0]?.text ?? '';
    expect(text).toMatch(/confirm/i);
    expect(await status()).toEqual({ id, companion: 'off', source: 'default', room: 'voice' });
    const confirm = /Confirmation required: (.+?)(?:"|$)/.exec(text)?.[1] ?? '';
    expect(confirm).toContain(id);
    const viaMcp = await h.mcp.callTool('meetings.companion', { slug: SLUG, id, companion: 'on', confirm });
    expect(viaMcp.isError, viaMcp.content[0]?.text).toBeFalsy();
    expect(mcpData(viaMcp)).toEqual({ id, companion: 'on', source: 'meeting', room: 'voice', changed: true });
    expect(await status()).toEqual({ id, companion: 'on', source: 'meeting', room: 'voice' });

    // The API switches it off (no confirmation for off), the terminal on again, and the series rule.
    expect((await h.api('meetings.companion', { slug: SLUG, id, companion: 'off' })).body.data).toEqual({
      id,
      companion: 'off',
      source: 'meeting',
      room: 'voice',
      changed: true,
    });
    await h.must(['meetings', 'companion', 'set', SLUG, id, 'on'], person);
    await h.must(['meetings', 'companion', 'set', SLUG, id, 'on', '--series'], person);
    expect(await status()).toEqual({ id, companion: 'on', source: 'series', room: 'voice' });
    expect((await h.run(['meetings', 'companion', 'status', SLUG, id])).out).toContain('series');

    // Where a room line may go is one meeting's choice (s18-speak-up): it switches that meeting on; a series refuses it.
    await h.must(['meetings', 'companion', 'set', SLUG, id, 'chat'], person);
    expect(await status()).toEqual({ id, companion: 'on', source: 'meeting', room: 'chat' });
    const onSeries = await h.api('meetings.companion', { slug: SLUG, id, companion: 'voice', series: true });
    expect(onSeries.status).not.toBe(200);
    expect(await status()).toEqual({ id, companion: 'on', source: 'meeting', room: 'chat' });

    const rows = (await h.audit()).filter((row) => String(row.reason).startsWith('companion_'));
    expect(rows.map(({ reason, surface }) => [reason, surface])).toEqual([
      ['companion_on', 'mcp'],
      ['companion_off', 'api'],
      ['companion_on', 'cli'],
      ['companion_series_on', 'cli'],
      ['companion_chat', 'cli'],
    ]);
    for (const row of rows) expect(row.subject_id).toBe(id);

    // The same change again is not a change and writes no row.
    const again = await h.mcp.callTool('meetings.companion', { slug: SLUG, id, companion: 'off', series: false });
    expect(mcpData(again).changed).toBe(true);
    const noop = await h.mcp.callTool('meetings.companion', { slug: SLUG, id, companion: 'off' });
    expect(mcpData(noop).changed).toBe(false);
  });
});

// s18-operator-replies, S18.35 (D27): the operator's replies are operations on the CLI, the API and MCP, except
// that asking the room and saying a line are not MCP tools, each with its written exclusion.
const REPLIES = ['meetings.companion.reply', 'meetings.companion.reply.ask', 'meetings.companion.reply.say'] as const;

describe('the operator replies on every surface but ask and say on MCP (S18.35, D27)', () => {
  it('an MCP client is offered the ready words, never ask or say, and both have their exclusion', async () => {
    h = await meetingsHome();
    expect(operations.get('meetings.companion.reply')?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    for (const name of ['meetings.companion.reply.ask', 'meetings.companion.reply.say']) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: false });
      const excluded = EXCLUSIONS.find((entry) => entry.name === name);
      expect(excluded).toMatchObject({ cli: true, api: true, mcp: false });
      expect(excluded?.why_not_mcp).toContain('AI client');
    }
    for (const name of REPLIES) expect(operations.get(name)).toMatchObject({ mutates: true, scopes: ['write'] });

    const onMcp = h.mcp.operations.map((op) => op.name);
    expect(onMcp).toContain('meetings.companion.reply');
    expect(onMcp).not.toContain('meetings.companion.reply.ask');
    expect(onMcp).not.toContain('meetings.companion.reply.say');
    const asked = await h.mcp.callTool('meetings.companion.reply.say', { slug: SLUG, id: 'meeting-1', line: 'Hi.' });
    expect(asked.isError).toBe(true);
  });

  it('a reply to a meeting nobody sits in is refused on every surface, and nothing is said', async () => {
    h = await meetingsHome();
    const id = await h.hold();
    const viaMcp = await h.mcp.callTool('meetings.companion.reply', { slug: SLUG, id, reply: 'stay_quiet' });
    expect(viaMcp.isError).toBe(true);
    const viaApi = await h.api('meetings.companion.reply.say', { slug: SLUG, id, line: 'Hello, room.' });
    expect(viaApi.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(viaApi.body)).not.toContain('Hello, room.');
    const viaCli = await h.run(['meetings', 'companion', 'ask', SLUG, id, 'pricing']);
    expect(viaCli.exitCode).not.toBe(0);
    expect(viaCli.err).not.toBe('');
  });
});
