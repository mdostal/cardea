// M5.95: 105 writes queued during an outage -> doctor reports 100 queued and 5 dropped,
// and the audit records the count with no memory text.
import { createDoctorContext } from '@cardea/conversation';
import { createInMemoryStorage } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpMemoryAdapter,
  createMemoryMcpDescriptor,
  type McpAuditEvent,
  REFERENCE_MEMORY_TOOLS,
} from '../../../src/adapters/memory/mcp/index.js';
import { createFixtureMcpMemoryServer } from '../../support/mcp-memory-fixture.js';

describe('M5.95 MCP bounded write queue', () => {
  const handles: { close(): Promise<void> }[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles
        .pop()!
        .close()
        .catch(() => {});
    }
  });

  it('bounded, persisted, counted', async () => {
    const server = createFixtureMcpMemoryServer();
    server.down = true;

    const storage = createInMemoryStorage().forAdapter('memory.mcp');
    const audits: McpAuditEvent[] = [];
    const client = await server.connect(50);
    handles.push(client);

    const adapter = createMcpMemoryAdapter({
      scopeId: 'studio',
      client,
      tools: REFERENCE_MEMORY_TOOLS,
      storage,
      timeoutMs: 50,
      onAudit: (e) => audits.push(e),
    });

    const secretMarker = 'PRIVATE-CALLER-NOTE-XYZ-999';
    for (let i = 1; i <= 105; i++) {
      await adapter.put(`k-${i}`, `${secretMarker}-${i}`);
    }

    const stats = await adapter.queueStats();
    expect(stats).toEqual({ queued: 100, dropped: 5 });

    // Doctor reports 100 queued and 5 dropped.
    const descriptor = createMemoryMcpDescriptor({ doctorStorage: () => storage });
    const findings = await descriptor.doctor(
      createDoctorContext({
        scopeId: 'studio',
        displayName: 'Studio',
        dir: '/tmp/studio/memory.mcp',
        hasSecret: async () => false,
        env: () => undefined,
      }),
    );
    expect(findings.some((f) => f.message.includes('100 queued') && f.message.includes('5 dropped'))).toBe(true);

    // Audit has drop events with counts and ZERO memory text.
    const dropAudits = audits.filter((a) => a.kind === 'queue_drop');
    expect(dropAudits.length).toBe(5);
    expect(dropAudits[dropAudits.length - 1]).toEqual({ kind: 'queue_drop', queued: 100, dropped: 5 });
    expect(JSON.stringify(audits)).not.toContain(secretMarker);
  });
});
