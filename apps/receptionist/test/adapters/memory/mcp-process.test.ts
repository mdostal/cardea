// M5.54: child-process fixture server over stdio — when the receptionist stops, the child has
// exited and no environment variable other than the named ones was passed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { connectMcpStdio, memoryMcp } from '../../../src/adapters/memory/mcp/index.js';
import { createAdapterMechanism } from '../../../src/core/main.js';
import { settingsHome } from '../../settings/helpers.js';

/** Variables the operating system itself puts into every child process; macOS adds the text encoding. */
const OS_ADDED: ReadonlySet<string> = new Set(['__CF_USER_TEXT_ENCODING']);

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('M5.54 MCP stdio child process', () => {
  const scratch: string[] = [];
  afterAll(() => {
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  });

  it('process is started narrowly and stopped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-mcp-proc-'));
    scratch.push(dir);
    const envDumpFile = join(dir, 'env.json');
    const serverScript = join(dir, 'fixture-stdio-server.mjs');

    // Minimal stdio MCP server that records its exact `process.env` to `envDumpFile`.
    writeFileSync(
      serverScript,
      `
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(envDumpFile)}, JSON.stringify(process.env));
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl = buf.indexOf('\\n');
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      const msg = JSON.parse(line);
      if (msg.id !== undefined) {
        let result = {};
        if (msg.method === 'initialize') {
          result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } };
        } else if (msg.method === 'tools/list') {
          result = { tools: [{ name: 'read_graph', description: 'read', inputSchema: { type: 'object' } }] };
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      }
    }
    nl = buf.indexOf('\\n');
  }
});
`,
    );

    const client = await connectMcpStdio({
      command: process.execPath,
      args: [serverScript],
      env: { ALLOWED_TOKEN: 'secret-value-123' },
      timeoutMs: 5_000,
    });

    const pid = client.pid;
    expect(typeof pid).toBe('number');
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['read_graph']);

    // Verify ONLY the named environment variable was passed (no PATH, HOME, CARDEA_*, etc.).
    const capturedEnv = JSON.parse(readFileSync(envDumpFile, 'utf8')) as Record<string, string>;
    expect(Object.keys(capturedEnv).filter((name) => !OS_ADDED.has(name))).toEqual(['ALLOWED_TOKEN']);
    expect(capturedEnv.ALLOWED_TOKEN).toBe('secret-value-123');

    // Stop the client and verify the child process has exited.
    await client.close();
    expect(isPidAlive(pid!)).toBe(false);
  });

  it('the server of a receptionist stops when the home is closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-mcp-dispose-'));
    scratch.push(dir);
    const pidFile = join(dir, 'pid');
    const server = join(dir, 'server.mjs');
    writeFileSync(
      server,
      `import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === 'initialize'
    ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } }
    : { tools: [{ name: 'read_graph', description: 'read', inputSchema: { type: 'object' } }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
}`,
    );
    const h = await settingsHome();
    const settings = { server: 'custom', command: process.execPath, args: [server] };
    const runtime = createAdapterMechanism({
      env: {},
      adapters: [...ADAPTERS.filter(({ id }) => id !== memoryMcp.id), memoryMcp],
      choose: (_scope, capability) =>
        capability === 'memory' ? { adapterId: memoryMcp.id, settings, revision: 1 } : null,
    }).open(h.home);
    const memory = await runtime.resolver.get('studio', 'memory');
    expect(memory).toMatchObject({ ok: true, adapterId: memoryMcp.id });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(isPidAlive(pid)).toBe(true);

    // Closing the home is all a command does when it is done; the server must not outlive it.
    await runtime.close();
    const alive = isPidAlive(pid);
    if (alive) process.kill(pid);
    expect(alive).toBe(false);
  });
});
