// PANT-3534: "Works with your AI" shows when an assistant last used this install over MCP. A tool call keeps the time
// and the scope, nothing else, at most once a minute; `status.get` reports it.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  MCP_LAST_USE_FILE,
  noteMcpUse,
  readMcpLastUse,
  resetMcpUseThrottle,
} from '../../src/control/mcp/last-use.js';
import type { HomePath } from '../../src/home/resolve.js';
import { statusGetOperation } from '../../src/operations/ops/status.js';

let home: HomePath;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cardea-mcp-use-')) as HomePath;
  resetMcpUseThrottle();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('keeps the time and the scope of the last use in a private file, nothing else', () => {
  expect(readMcpLastUse(home)).toBeNull();
  noteMcpUse(home, 'read', new Date('2026-12-25T10:00:00.000Z'));
  const file = join(home, MCP_LAST_USE_FILE);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ at: '2026-12-25T10:00:00.000Z', scope: 'read' });
  expect(statSync(file).mode & 0o077).toBe(0);
  expect(readMcpLastUse(home)).toEqual({ at: '2026-12-25T10:00:00.000Z', scope: 'read' });
});

it('writes at most once a minute per scope', () => {
  noteMcpUse(home, 'read', new Date('2026-12-25T10:00:00.000Z'));
  noteMcpUse(home, 'read', new Date('2026-12-25T10:00:30.000Z'));
  expect(readMcpLastUse(home)?.at).toBe('2026-12-25T10:00:00.000Z');
  noteMcpUse(home, 'read', new Date('2026-12-25T10:01:00.000Z'));
  expect(readMcpLastUse(home)?.at).toBe('2026-12-25T10:01:00.000Z');
  noteMcpUse(home, 'write', new Date('2026-12-25T10:01:10.000Z'));
  expect(readMcpLastUse(home)).toEqual({ at: '2026-12-25T10:01:10.000Z', scope: 'write' });
});

it('reads a file it did not write as no use, and a home it cannot write never fails the call', () => {
  writeFileSync(join(home, MCP_LAST_USE_FILE), JSON.stringify({ at: 'yesterday', scope: 'read', client: 'x' }));
  expect(readMcpLastUse(home)).toBeNull();
  writeFileSync(join(home, MCP_LAST_USE_FILE), 'not json');
  expect(readMcpLastUse(home)).toBeNull();
  expect(() => noteMcpUse(join(home, 'missing') as HomePath, 'full')).not.toThrow();
});

it('status.get reports the last use, and leaves it out when there was none', async () => {
  const ctx = { home, services: { receptionistStatus: async () => [] } } as never;
  expect(await statusGetOperation.handler(ctx, {})).not.toHaveProperty('ai');
  noteMcpUse(home, 'full', new Date('2026-12-25T10:00:00.000Z'));
  expect((await statusGetOperation.handler(ctx, {})).ai).toEqual({
    last_used_at: '2026-12-25T10:00:00.000Z',
    scope: 'full',
  });
});
