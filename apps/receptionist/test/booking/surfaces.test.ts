// D4.18 — Given an API and an MCP client, When each sets `booking.mode`, Then it is a pending approval.
import { describe, expect, it } from 'vitest';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import type { ApprovalsPort, PendingApproval } from '../../src/control/approvals/port.js';
import { settingsSetOperation } from '../../src/operations/ops/settings.js';
import { protectedBlockOf } from '../../src/settings/protected.js';

function fakeApprovals(): { port: ApprovalsPort; requests: PendingApproval[] } {
  const requests: PendingApproval[] = [];
  let seq = 1;
  const port: ApprovalsPort = {
    async request(input) {
      const pending: PendingApproval = {
        id: `apr_${seq++}`,
        operation: input.operation,
        receptionistSlug: input.receptionistSlug ?? null,
        inputJson: JSON.stringify(input.input),
        inputHash: 'test-hash',
        summary: input.summary,
        surface: input.surface,
        createdAt: Date.now(),
        expiresAt: Date.now() + 600_000,
        status: 'pending',
      };
      requests.push(pending);
      return pending;
    },
    async list() {
      return requests;
    },
    async ranOut() {
      return [];
    },
    async askAgain() {
      throw new Error('not used');
    },
    async approve() {
      throw new Error('not used');
    },
    async refuse() {
      throw new Error('not used');
    },
    async rejectCode() {
      throw new Error('not used');
    },
  };
  return { port, requests };
}

describe('D4.18 booking.mode requires pending approval over API and MCP', () => {
  it('marks booking.mode as a protected setting', () => {
    expect(protectedBlockOf('booking.mode')).toBe('booking_settings');
  });

  it('creates a pending approval when an API client sets booking.mode', async () => {
    const { port, requests } = fakeApprovals();
    const res = await gateApprovalRequired({
      op: settingsSetOperation,
      input: { slug: 'main', key: 'booking.mode', value: 'book' },
      surface: 'api',
      approvals: port,
    });
    expect(res.gated).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.surface).toBe('api');
  });

  it('creates a pending approval when an MCP client sets booking.mode', async () => {
    const { port, requests } = fakeApprovals();
    const res = await gateApprovalRequired({
      op: settingsSetOperation,
      input: { slug: 'main', key: 'booking.mode', value: 'book' },
      surface: 'mcp',
      approvals: port,
    });
    expect(res.gated).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.surface).toBe('mcp');
  });
});
