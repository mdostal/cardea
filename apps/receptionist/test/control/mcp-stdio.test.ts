import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { operationsForScopes } from '../../src/control/guards.js';
import { createMcpServer, grantedScopesForMcp, type McpScope } from '../../src/control/mcp/server.js';
import { startMcpStdio } from '../../src/control/mcp/stdio.js';
import { runDoctor } from '../../src/core/doctor.js';
import { initInstance } from '../../src/core/init.js';
import { instanceServices } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';

function createInMemoryStdioClientTransport(
  toServer: PassThrough,
  fromServer: PassThrough,
  onRawLine?: (line: string) => void,
): Transport {
  let buffer = '';
  const transport: Transport = {
    async start() {
      fromServer.setEncoding('utf8');
      fromServer.on('data', (chunk: string) => {
        buffer += chunk;
        let nl = buffer.indexOf('\n');
        while (nl !== -1) {
          const line = buffer.slice(0, nl).replace(/\r$/, '');
          buffer = buffer.slice(nl + 1);
          if (line.length > 0) {
            onRawLine?.(line);
            transport.onmessage?.(JSON.parse(line) as JSONRPCMessage);
          }
          nl = buffer.indexOf('\n');
        }
      });
      fromServer.on('end', () => {
        transport.onclose?.();
      });
    },
    async send(message: JSONRPCMessage) {
      toServer.write(`${JSON.stringify(message)}\n`);
    },
    async close() {
      toServer.end();
      fromServer.destroy();
    },
  };
  return transport;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function setupHome(): Promise<HomePath> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-mcp-stdio-')) as HomePath;
  dirs.push(home);
  const res = await initInstance(home, {
    slug: 'studio' as Slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
  });
  expect(res.ok).toBe(true);
  return home;
}

describe('R0.18 MCP over stdio (B6b.13, B6b.23)', () => {
  it('refuses to start without an initialized home', async () => {
    const emptyHome = mkdtempSync(join(tmpdir(), 'cardea-mcp-uninit-')) as HomePath;
    dirs.push(emptyHome);
    const services = instanceServices(process.env);
    let stderr = '';
    let stdout = '';
    const outStream = new PassThrough();
    outStream.on('data', (chunk) => {
      stdout += String(chunk);
    });

    const result = await startMcpStdio({
      home: emptyHome,
      ops: operations,
      services,
      stdout: outStream,
      stderr: (text) => {
        stderr += text;
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.exitCode).not.toBe(0);
    expect(stderr).toContain('cardea init');
    expect(stdout).toBe('');
  });

  it('stdout carries only protocol frames', async () => {
    const home = await setupHome();
    const services = instanceServices(process.env);
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    const rawLines: string[] = [];

    const started = await startMcpStdio({
      home,
      ops: operations,
      services,
      stdin: toServer,
      stdout: fromServer,
      stderr: () => undefined,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const client = new Client({ name: 'stdio-purity-test', version: '0.1.0' });
    try {
      await client.connect(createInMemoryStdioClientTransport(toServer, fromServer, (line) => rawLines.push(line)));
      await client.listTools();
      await client.callTool({ name: 'status.get', arguments: {} });
      expect(rawLines.length).toBeGreaterThan(0);
      for (const line of rawLines) {
        const frame = JSON.parse(line) as { jsonrpc?: string };
        expect(frame.jsonrpc).toBe('2.0');
      }
    } finally {
      await client.close();
      await started.close();
    }
  });

  it('no flag lists only read tools', async () => {
    const home = await setupHome();
    const services = instanceServices(process.env);

    for (const scope of ['read', 'write', 'full'] as McpScope[]) {
      const server = createMcpServer(operations, { home, services }, scope === 'read' ? {} : { scope });
      const toServer = new PassThrough();
      const fromServer = new PassThrough();
      const stdio = await server.connectStdio({ stdin: toServer, stdout: fromServer });
      const client = new Client({ name: `scope-${scope}`, version: '0.1.0' });
      try {
        await client.connect(createInMemoryStdioClientTransport(toServer, fromServer));
        const list = await client.listTools();
        const actual = list.tools.map((t) => t.name).sort();
        const expected = operationsForScopes(operations, grantedScopesForMcp(scope), 'mcp')
          .map((op) => op.name)
          .sort();
        expect(actual).toEqual(expected);
      } finally {
        await client.close();
        await stdio.close();
        await server.close();
      }
    }

    // Direct call to a write operation on a default (read) server is refused with forbidden.
    const readServer = createMcpServer(operations, { home, services });
    const denied = await readServer.callTool('settings.set', { slug: 'studio', key: 'brand', value: 'X' });
    expect(denied.isError).toBe(true);
    expect(JSON.parse(denied.content[0]?.text ?? '{}')).toMatchObject({ error: { code: 'forbidden' } });
    await readServer.close();
  });

  it('doctor warns that a stdio mcp client is the operator', async () => {
    const home = await setupHome();
    const workDir = mkdtempSync(join(tmpdir(), 'cardea-mcp-cwd-'));
    const fakeUserHome = mkdtempSync(join(tmpdir(), 'cardea-mcp-userhome-'));
    dirs.push(workDir, fakeUserHome);

    // Without config or CARDEA_MCP_HTTP=1, no MCP warning.
    const cleanFindings = await runDoctor({
      home,
      env: { ...process.env, HOME: fakeUserHome, CARDEA_MCP_HTTP: undefined },
      cwd: workDir,
    });
    expect(cleanFindings.some((f) => f.message.toLowerCase().includes('stdio mcp client'))).toBe(false);

    // With CARDEA_MCP_HTTP=1, warning appears.
    const httpFindings = await runDoctor({
      home,
      env: { ...process.env, HOME: fakeUserHome, CARDEA_MCP_HTTP: '1' },
      cwd: workDir,
    });
    expect(
      httpFindings.some(
        (f) =>
          f.level === 'warn' &&
          f.message.toLowerCase().includes("a stdio mcp client acts with the operator's own authority"),
      ),
    ).toBe(true);

    // With .mcp.json naming `cardea mcp`, warning appears.
    writeFileSync(
      join(workDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { cardea: { command: 'cardea', args: ['mcp'] } } }),
    );
    const configFindings = await runDoctor({
      home,
      env: { ...process.env, HOME: fakeUserHome, CARDEA_MCP_HTTP: undefined },
      cwd: workDir,
    });
    expect(
      configFindings.some(
        (f) =>
          f.level === 'warn' &&
          f.message.toLowerCase().includes("a stdio mcp client acts with the operator's own authority"),
      ),
    ).toBe(true);
  });
});
