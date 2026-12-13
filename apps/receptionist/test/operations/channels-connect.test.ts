// C4.21: connecting a text channel is approval-required (channels plan 4.2, 4.9; D41). At the terminal
// the adapter's wizard step asks for its secret, the entry is created operator_only, the secret is
// stored in the receptionist's namespace and the channel runs. Over the API and MCP the call only
// creates a pending approval; no request field may carry a secret.
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT, channelsHome, OTHER, TYPED_TOKEN } from '../channels/harness.js';
import { snapshot } from '../settings/helpers.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe('C4.21 channels.connect', () => {
  it('connect is approval-required', async () => {
    const h = await channelsHome();
    close = h.close;

    // Terminal: the person confirms, types the token the wizard step asks for, and the channel runs.
    const connected = await h.run(['channels', 'connect', 'studio', CHAT], h.person);
    expect(connected.err).toBe('');
    expect(connected.code).toBe(0);
    expect(h.asked).toEqual([{ name: 'BOT_TOKEN', label: 'Bot token', required: true }]);
    expect(connected.out).not.toContain(TYPED_TOKEN);
    expect(await h.channelsDoc()).toEqual([{ id: CHAT, settings: {}, audience: 'operator_only' }]);
    expect(await h.secret(CHAT)).toBe(TYPED_TOKEN);
    await h.connected.sync();
    expect(h.connected.list()).toMatchObject([{ id: CHAT, audience: 'operator_only', state: 'running' }]);
    expect(h.probes.get(CHAT)?.tokens).toEqual([TYPED_TOKEN]);
    expect(h.probes.get(CHAT)?.runs).toHaveLength(1);

    // A script cannot connect: --yes does not apply and nothing is asked.
    const scripted = await h.run(['channels', 'connect', 'studio', OTHER, '--yes']);
    expect(scripted.code).toBe(1);

    const before = await snapshot(h);

    // API and MCP: a secret in the payload is refused before any approval is recorded.
    const withSecret = await h.api('channels.connect', {
      slug: 'studio',
      adapter: OTHER,
      settings: { bot_token: 'not-a-real-token' },
    });
    expect(withSecret.statusCode).toBe(400);
    expect(withSecret.body).not.toContain('not-a-real-token');
    const mcpSecret = await h.mcp.callTool('channels.connect', {
      slug: 'studio',
      adapter: OTHER,
      settings: { api_key: 'not-a-real-key' },
    });
    expect(mcpSecret.isError).toBe(true);
    expect(await h.approvals.list()).toEqual([]);

    // Without one: only a pending approval; the settings are unchanged and nothing starts.
    const pending = await h.api('channels.connect', { slug: 'studio', adapter: OTHER });
    expect(pending.statusCode).toBe(202);
    const approvalId = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    const viaMcp = await h.mcp.callTool('channels.connect', { slug: 'studio', adapter: OTHER });
    expect(viaMcp.isError).toBeFalsy();
    expect(
      (JSON.parse(viaMcp.content[0]?.text ?? '{}') as { data: { pending_approval: { id: string } } }).data
        .pending_approval.id,
    ).toBe(approvalId);
    expect(await snapshot(h)).toEqual(before);
    expect(await h.secret(OTHER)).toBeUndefined();
    await h.connected.sync();
    expect(h.connected.list().map((view) => view.id)).toEqual([CHAT]);

    // The person who approves it at the terminal types the secret; then it is connected.
    h.asked.length = 0;
    const approved = await h.run(['approve', approvalId], h.person);
    expect(approved.err).toBe('');
    expect(approved.code).toBe(0);
    expect(h.asked.map((field) => field.name)).toEqual(['BOT_TOKEN']);
    expect(await h.channelsDoc()).toEqual([
      { id: CHAT, settings: {}, audience: 'operator_only' },
      { id: OTHER, settings: {}, audience: 'operator_only' },
    ]);
    expect(await h.secret(OTHER)).toBe(TYPED_TOKEN);
    await h.connected.sync();
    expect(h.connected.list()).toMatchObject([
      { id: CHAT, state: 'running' },
      { id: OTHER, state: 'running' },
    ]);
  });
});
