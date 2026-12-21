// PANT-2998: starting a stdio memory server is not a call. With no timeout configured it gets a
// start's time; a configured timeout bounds the start as well; a call keeps the call limit.
import { describe, expect, it } from 'vitest';
import {
  connectMcpStdio,
  MCP_DEFAULT_START_TIMEOUT_MS,
  MCP_DEFAULT_TIMEOUT_MS,
} from '../../../src/adapters/memory/mcp/client.js';

describe('memory.mcp start limit (PANT-2998)', () => {
  it('gives the start more time than a call by default', () => {
    expect(MCP_DEFAULT_START_TIMEOUT_MS).toBeGreaterThan(MCP_DEFAULT_TIMEOUT_MS);
  });

  it('a server that never answers the handshake fails at the start limit, not the call limit', async () => {
    const started = Date.now();
    await expect(
      connectMcpStdio({
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        env: {},
        timeoutMs: 100,
        startTimeoutMs: 600,
      }),
    ).rejects.toThrow(/did not respond within 600ms/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
  });

  it('without a start limit the call limit bounds the start, as before', async () => {
    await expect(
      connectMcpStdio({
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        env: {},
        timeoutMs: 150,
      }),
    ).rejects.toThrow(/did not respond within 150ms/);
  });
});
