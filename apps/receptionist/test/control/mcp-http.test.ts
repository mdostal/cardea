import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  Client,
  type JSONRPCMessage,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { initInstance } from '../../src/core/init.js';
import { instanceServices, startService } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createTokenReader, secretsPath } from '../../src/home/token.js';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';

function createInMemoryStdioClientTransport(toServer: PassThrough, fromServer: PassThrough): Transport {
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

async function setupHome(): Promise<{ home: HomePath; token: string }> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-mcp-http-')) as HomePath;
  dirs.push(home);
  const res = await initInstance(home, {
    slug: 'studio' as Slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
  });
  expect(res.ok).toBe(true);
  const token = await createTokenReader(secretsPath(home))();
  return { home, token };
}

describe('R0.18 MCP over Streamable HTTP (B6b.14)', () => {
  it('mcp over http is off by default', async () => {
    const { home, token } = await setupHome();
    const service = await startService({
      home,
      env: { ...process.env, CARDEA_MCP_HTTP: undefined },
      config: { operator: { host: '127.0.0.1', port: 0 } },
    });
    try {
      const res = await fetch(`${service.operatorUrl}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status).toBe(404);
    } finally {
      await service.close();
    }
  });

  it('mounted only on the operator listener', async () => {
    const { home, token } = await setupHome();
    const service = await startService({
      home,
      env: { ...process.env, CARDEA_MCP_HTTP: '1' },
      config: {
        operator: { host: '127.0.0.1', port: 0 },
        public: { host: '127.0.0.1', port: 0 },
      },
    });
    try {
      // Without bearer token -> 401
      const unauth = await fetch(`${service.operatorUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(unauth.status).toBe(401);

      // With evil Host header -> 403
      const badHost = await service.listeners.operator.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          host: 'evil.example',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
      expect(badHost.statusCode).toBe(403);

      // Public listener never mounts /mcp (404)
      if (service.publicUrl) {
        const pubRes = await fetch(`${service.publicUrl}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(pubRes.status).toBe(404);
      }
    } finally {
      await service.close();
    }
  });

  it('same tool list as stdio', async () => {
    const { home, token } = await setupHome();
    const services = instanceServices(process.env);
    const service = await startService({
      home,
      env: { ...process.env, CARDEA_MCP_HTTP: '1' },
      config: { operator: { host: '127.0.0.1', port: 0 } },
    });

    // Stdio tool list for operator (full scope)
    const stdioServer = createMcpServer(operations, { home, services }, { scope: 'full' });
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    const stdioHandle = await stdioServer.connectStdio({ stdin: toServer, stdout: fromServer });
    const stdioClient = new Client({ name: 'cmp-stdio', version: '0.1.0' });
    const httpClient = new Client({ name: 'cmp-http', version: '0.1.0' });

    try {
      await stdioClient.connect(createInMemoryStdioClientTransport(toServer, fromServer));
      const stdioTools = (await stdioClient.listTools()).tools.map((t) => t.name).sort();

      const httpTransport = new StreamableHTTPClientTransport(new URL(`${service.operatorUrl}/mcp`), {
        requestInit: {
          headers: {
            authorization: `Bearer ${token}`,
          },
        },
      });
      await httpClient.connect(httpTransport);
      const httpTools = (await httpClient.listTools()).tools.map((t) => t.name).sort();

      expect(httpTools).toEqual(stdioTools);
    } finally {
      await httpClient.close();
      await stdioClient.close();
      await stdioHandle.close();
      await stdioServer.close();
      await service.close();
    }
  });

  it('no a2a route on either listener', async () => {
    const { home, token } = await setupHome();
    const service = await startService({
      home,
      env: { ...process.env, CARDEA_MCP_HTTP: '1' },
      config: {
        operator: { host: '127.0.0.1', port: 0 },
        public: { host: '127.0.0.1', port: 0 },
      },
    });
    const a2aPaths = ['/.well-known/agent-card.json', '/.well-known/agent.json', '/a2a', '/a2a/v1', '/api/v1/a2a'];
    try {
      for (const path of a2aPaths) {
        const opGet = await fetch(`${service.operatorUrl}${path}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(opGet.status, `operator GET ${path}`).toBe(404);

        const opPost = await fetch(`${service.operatorUrl}${path}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({}),
        });
        expect(opPost.status, `operator POST ${path}`).toBe(404);

        if (service.publicUrl) {
          const pubGet = await fetch(`${service.publicUrl}${path}`);
          expect(pubGet.status, `public GET ${path}`).toBe(404);

          const pubPost = await fetch(`${service.publicUrl}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          expect(pubPost.status, `public POST ${path}`).toBe(404);
        }
      }
    } finally {
      await service.close();
    }
  });
});
