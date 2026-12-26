// When an AI assistant last used this install over MCP (PANT-3534), for "Works with your AI": the time and the
// scope it had, nothing else. No client name, tool name or argument is kept, so nothing from outside lands here.
// A tool call writes `<home>/mcp-last-use.json` at most once a minute per process; a failed write never fails
// the call.
import { z } from 'zod';
import { readPrivateFile, writePrivateFile } from '../../home/private-file.js';
import type { HomePath } from '../../home/resolve.js';
import type { McpScope } from './server.js';

export const MCP_LAST_USE_FILE = 'mcp-last-use.json';

/** Calls closer together than this write once. */
const EVERY_MS = 60_000;

const lastUse = z.strictObject({ at: z.iso.datetime(), scope: z.enum(['read', 'write', 'full']) });

export type McpLastUse = z.infer<typeof lastUse>;

const written = new Map<string, number>();

/** Notes that an MCP client called a tool with `scope` now. */
export function noteMcpUse(home: HomePath, scope: McpScope, now: Date = new Date()): void {
  const before = written.get(`${home}\0${scope}`);
  if (before !== undefined && now.getTime() - before < EVERY_MS) return;
  written.set(`${home}\0${scope}`, now.getTime());
  try {
    writePrivateFile(home, MCP_LAST_USE_FILE, `${JSON.stringify({ at: now.toISOString(), scope })}\n`);
  } catch {
    // A home that cannot be written (not set up yet, read-only): the call goes on and nothing is shown.
  }
}

/** The last use, or null when there was none or the file is not one this wrote. */
export function readMcpLastUse(home: HomePath): McpLastUse | null {
  try {
    const text = readPrivateFile(home, MCP_LAST_USE_FILE);
    if (text === undefined) return null;
    const parsed = lastUse.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Forgets the per-process throttle (tests). */
export function resetMcpUseThrottle(): void {
  written.clear();
}
