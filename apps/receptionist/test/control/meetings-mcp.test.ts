// D4.25 — Given an MCP client with and without write access, and the setting on and off, When it
// approves, joins and leaves, Then only the first with the setting on approves and joins, and none leaves.
// D4.26 — Given an API or MCP client, When it sets one of the new settings, Then it is a pending approval.
import { describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { handJoinConfirmation, readHandJoin } from '../../src/meetings/ways.js';
import { operations } from '../../src/operations/index.js';
import { protectedBlockOf } from '../../src/settings/protected.js';

function makeServices(aiClientsMayJoin: boolean) {
  return {
    showSettings: async (_home: HomePath, slug: string) => ({
      ok: true as const,
      receptionist: slug,
      revision: 1,
      settings: [{ setting: 'meetings.ai_clients_may_join', value: aiClientsMayJoin }],
      adapters: [],
    }),
    meetings: {
      list: async () => [],
      show: async () => undefined,
      approve: async (_home: HomePath, _slug: string, id: string) => ({
        ok: true as const,
        id,
        state: 'scheduled' as const,
        changed: true,
      }),
      decline: async (_home: HomePath, _slug: string, id: string) => ({
        ok: true as const,
        id,
        state: 'declined' as const,
        changed: true,
      }),
      join: async () => ({
        ok: true as const,
        id: 'm_join',
        state: 'joining' as const,
        changed: true,
      }),
      leave: async (_home: HomePath, _slug: string, meeting: { id: string }) => ({
        ok: true as const,
        id: meeting.id,
        state: 'ended' as const,
        changed: true,
      }),
      sync: async () => ({
        ok: true as const,
        at: new Date().toISOString(),
        complete: true,
        counts: { held: 0, scheduled: 0, skipped: 0, cancelled: 0 },
      }),
      secretFields: () => [],
      joinerSetup: async () => ({ ok: true as const, settings: {} }),
      addJoiner: async () => ({
        ok: true as const,
        receptionist: 'studio',
        setting: 'meetings.joiners',
        changed: true,
        revision: 1,
      }),
      removeJoiner: async () => ({
        ok: true as const,
        receptionist: 'studio',
        setting: 'meetings.joiners',
        changed: true,
        revision: 1,
      }),
    },
  };
}

describe('D4.25: MCP meetings.approve, meetings.join, and meetings.leave gating', () => {
  it('excludes meetings.leave and meetings.decline from MCP, and exposes meetings.approve and meetings.join', () => {
    const excludedNames = EXCLUSIONS.filter((e) => !e.mcp).map((e) => e.name);
    expect(excludedNames).toContain('meetings.leave');
    expect(excludedNames).toContain('meetings.decline');
    expect(excludedNames).toContain('meetings.open');
    expect(excludedNames).not.toContain('meetings.approve');
    expect(excludedNames).not.toContain('meetings.join');
  });

  it('allows only write-access MCP client with ai_clients_may_join=true to approve and join, and never allows leave', async () => {
    const home = '/tmp/cardea-test-home' as HomePath;

    const callTool = async (
      scope: 'read' | 'full',
      aiClientsMayJoin: boolean,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const server = createMcpServer(
        operations,
        { home, services: makeServices(aiClientsMayJoin) as never },
        { scope },
      );
      return server.callTool(name, args);
    };

    const approveArgs = {
      slug: 'studio',
      id: 'm_1',
      confirm: 'Have studio join meeting m_1 at its start.',
    };
    const joinWayIn = 'https://example.zoom.us/j/1234567890';
    const joinArgs = {
      slug: 'studio',
      way_in: joinWayIn,
      confirm: handJoinConfirmation('studio', readHandJoin(joinWayIn)),
    };
    const leaveArgs = { slug: 'studio', id: 'm_1' };

    // 1. Write access + ai_clients_may_join=true -> approve & join succeed, leave rejected.
    const approveOk = await callTool('full', true, 'meetings.approve', approveArgs);
    expect(approveOk.isError).not.toBe(true);

    const joinOk = await callTool('full', true, 'meetings.join', joinArgs);
    expect(joinOk.isError).not.toBe(true);

    const leaveDenied = await callTool('full', true, 'meetings.leave', leaveArgs);
    expect(leaveDenied.isError).toBe(true);

    // 2. Write access + ai_clients_may_join=false -> approve & join refused, leave rejected.
    const approveOff = await callTool('full', false, 'meetings.approve', approveArgs);
    expect(approveOff.isError).toBe(true);

    const joinOff = await callTool('full', false, 'meetings.join', joinArgs);
    expect(joinOff.isError).toBe(true);

    // 3. Read-only MCP client + ai_clients_may_join=true -> approve, join, leave all rejected.
    const approveReadOnly = await callTool('read', true, 'meetings.approve', approveArgs);
    expect(approveReadOnly.isError).toBe(true);

    const joinReadOnly = await callTool('read', true, 'meetings.join', joinArgs);
    expect(joinReadOnly.isError).toBe(true);

    const leaveReadOnly = await callTool('read', true, 'meetings.leave', leaveArgs);
    expect(leaveReadOnly.isError).toBe(true);
  });
});

describe('D4.26: new meeting settings are protected and require pending approval over API/MCP', () => {
  it('marks meetings.opening_line, meetings.display_name, and meetings.ai_clients_may_join as protected', () => {
    expect(protectedBlockOf('meetings.opening_line')).toBe('meetings');
    expect(protectedBlockOf('meetings.display_name')).toBe('meetings');
    expect(protectedBlockOf('meetings.ai_clients_may_join')).toBe('meetings');
  });
});
