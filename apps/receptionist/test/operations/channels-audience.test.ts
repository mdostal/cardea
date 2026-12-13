// C4.22: widening a text channel to guests waits for a person; narrowing does not (channels plan 4.3,
// 4.9). Over the API and MCP `guests` only creates a pending approval and the running channel keeps
// answering the operator only; after the terminal approval it answers guests with no restart. Narrowing
// takes a confirmation and no approval.
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT, channelsHome } from '../channels/harness.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const audienceOf = async (h: Awaited<ReturnType<typeof channelsHome>>) =>
  (await h.channelsDoc())?.find((entry) => entry.id === CHAT)?.audience;

describe('C4.22 channels.audience', () => {
  it('widening waits for a person, narrowing does not', async () => {
    const h = await channelsHome();
    close = h.close;
    expect((await h.run(['channels', 'connect', 'studio', CHAT], h.person)).code).toBe(0);
    await h.connected.sync();
    const probe = h.probes.get(CHAT);
    expect(probe?.audience?.()).toBe('operator_only');

    // API and MCP: a pending approval only; the running channel still serves the operator only.
    const widen = { slug: 'studio', adapter: CHAT, audience: 'guests' };
    const pending = await h.api('channels.audience', widen);
    expect(pending.statusCode).toBe(202);
    const approvalId = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    // A typed confirmation never stands in for the approval.
    const confirmed = await h.api('channels.audience', {
      ...widen,
      confirm: `Let anyone who writes to ${CHAT} talk with studio: the channel then answers guests, not only you.`,
    });
    expect(confirmed.statusCode).toBe(202);
    const viaMcp = await h.mcp.callTool('channels.audience', widen);
    expect(viaMcp.isError).toBeFalsy();
    expect(viaMcp.content[0]?.text).toContain(approvalId);
    expect(await audienceOf(h)).toBe('operator_only');
    await h.connected.sync();
    expect(probe?.audience?.()).toBe('operator_only');

    // A script cannot widen it either.
    expect((await h.run(['channels', 'audience', 'studio', CHAT, 'guests', '--yes'])).code).toBe(1);
    expect(await audienceOf(h)).toBe('operator_only');

    // The terminal approval widens it; the running channel answers guests without a restart.
    const approved = await h.run(['approve', approvalId], h.person);
    expect(approved.err).toBe('');
    expect(approved.code).toBe(0);
    expect(await audienceOf(h)).toBe('guests');
    expect(probe?.audience?.()).toBe('guests');
    expect(probe?.runs).toHaveLength(1);
    expect(probe?.aborts).toBe(0);

    // Narrowing: a confirmation, never an approval.
    const approvalsBefore = (await h.approvals.list()).length;
    const narrow = { slug: 'studio', adapter: CHAT, audience: 'operator_only' };
    const unconfirmed = await h.api('channels.audience', narrow);
    expect(unconfirmed.statusCode).toBeGreaterThanOrEqual(400);
    expect(await audienceOf(h)).toBe('guests');
    const narrowed = await h.api('channels.audience', {
      ...narrow,
      confirm: `Narrow ${CHAT} on studio to the operator only: guests who write to it are no longer answered.`,
    });
    expect(narrowed.statusCode).toBe(200);
    expect(await audienceOf(h)).toBe('operator_only');
    expect(probe?.audience?.()).toBe('operator_only');
    expect(await h.approvals.list()).toHaveLength(approvalsBefore);

    // On the CLI a person at the prompt widens it; --yes is enough to narrow it.
    expect((await h.run(['channels', 'audience', 'studio', CHAT, 'guests'], h.person)).code).toBe(0);
    expect(probe?.audience?.()).toBe('guests');
    const yes = await h.run(['channels', 'audience', 'studio', CHAT, 'operator_only', '--yes']);
    expect(yes.code).toBe(0);
    expect(probe?.audience?.()).toBe('operator_only');
    expect(probe?.runs).toHaveLength(1);
  });
});
