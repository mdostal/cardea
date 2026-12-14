// M5.52: wizard checks the MCP memory server — default bundled server lists tools and features;
// custom command that does not exist fails with a plain sentence.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CONVERSATION_TOOLS,
  checkMcpMemoryServer,
  memoryMcp,
  REFERENCE_MEMORY_TOOLS,
} from '../../../src/adapters/memory/mcp/index.js';
import { createFixtureMcpMemoryServer } from '../../support/mcp-memory-fixture.js';

describe('M5.52 MCP memory wizard', () => {
  const scratch: string[] = [];
  afterAll(() => {
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  });

  it('wizard checks the server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-mcp-wizard-'));
    scratch.push(dir);

    // Wizard step accepts default bundled choice with no extra question.
    const serverStep = memoryMcp.wizardSteps[0]!;
    expect(serverStep.id).toBe('server');
    expect(serverStep.check?.({ server: 'bundled' })).toBeUndefined();
    expect(serverStep.check?.({ server: 'custom' })).toMatch(/executable name or absolute path/i);

    // Bundled default check lists tools and features.
    const fixture = createFixtureMcpMemoryServer();
    const ok = await checkMcpMemoryServer(
      {},
      {
        dataFilePath: join(dir, 'memory.json'),
        connect: () => fixture.connect(),
      },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.mode).toBe('bundled');
      expect([...ok.tools].sort()).toEqual([...REFERENCE_MEMORY_TOOLS, ...CONVERSATION_TOOLS].sort());
      expect(ok.features).toEqual({ graph: true, search: true, erase: true, export: true, conversations: true });
    }

    // Custom command that does not exist fails with a plain sentence.
    const bad = await checkMcpMemoryServer(
      { server: 'custom', command: '/nonexistent-cardea-mcp-server-binary-xyz' },
      { dataFilePath: join(dir, 'memory.json') },
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.message).toMatch(/does not exist|could not be found|Could not connect/i);
    }
  });
});
