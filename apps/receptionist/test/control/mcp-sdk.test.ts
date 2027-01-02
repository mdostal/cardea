import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  Client,
  type JSONRPCMessage,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  collectModuleReferences,
  engineDependencyFindings,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../test/support/source-scan.js';
import { createMcpSdkServer } from '../../src/control/mcp/sdk.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

/** The application files allowed to import the MCP SDK: server wrapper (B6b.1), and the client wrappers of memory (M5.55) and of the browser joiner (J3.99). */
const WRAPPERS = [
  ['adapters', 'channel', 'meet-browser', 'client.ts'].join(sep),
  ['adapters', 'memory', 'mcp', 'client.ts'].join(sep),
  ['control', 'mcp', 'sdk.ts'].join(sep),
];

const isMcpSdk = (specifier: string) => specifier.startsWith('@modelcontextprotocol/');

/** Every file under `srcDir` that names the MCP SDK, relative to `srcDir`. */
function sdkImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isMcpSdk(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

/**
 * Minimal newline-delimited JSON-RPC client transport over an in-memory stream pair,
 * exercising the server's real `StdioServerTransport` without spawning a child process.
 */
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

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('R0.18 MCP SDK spike (B6b.1)', () => {
  it('one tool round-trips over stdio and streamable http', async () => {
    const inputSchema = z.object({
      greeting: z.string().min(1),
    });
    const outputSchema = z.object({
      echo: z.string(),
    });

    const mcp = createMcpSdkServer({ name: 'cardea-spike', version: '0.1.0' });
    mcp.registerTool({
      name: 'spike.echo',
      title: 'Echo a greeting',
      annotations: { readOnlyHint: true, destructiveHint: false },
      description: 'Echo a greeting for the MCP SDK spike.',
      inputSchema,
      outputSchema,
      handler: async ({ greeting }) => ({
        content: [{ type: 'text', text: JSON.stringify({ echo: greeting }) }],
        structuredContent: { echo: greeting },
      }),
    });

    // 1. Stdio round-trip over an in-memory stream pair
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const stdioHandle = await mcp.connectStdio({
      stdin: clientToServer,
      stdout: serverToClient,
    });
    const stdioClient = new Client({ name: 'spike-stdio-client', version: '0.1.0' });
    try {
      await stdioClient.connect(createInMemoryStdioClientTransport(clientToServer, serverToClient));
      const list = await stdioClient.listTools();
      expect(list.tools[0]).toMatchObject({
        title: 'Echo a greeting',
        annotations: { readOnlyHint: true, destructiveHint: false },
      });
      expect(list.tools.map((t) => t.name)).toContain('spike.echo');

      const called = await stdioClient.callTool({
        name: 'spike.echo',
        arguments: { greeting: 'hello-stdio' },
      });
      expect(called.isError).not.toBe(true);
      expect(called.structuredContent).toEqual({ echo: 'hello-stdio' });
    } finally {
      await stdioClient.close();
      await stdioHandle.close();
    }

    // 2. Streamable HTTP round-trip mounted on Fastify 5 with fastify-type-provider-zod
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);

    const typed = app.withTypeProvider<ZodTypeProvider>();
    typed.get(
      '/ping',
      {
        schema: {
          response: {
            200: z.object({ ok: z.boolean() }),
          },
        },
      },
      async () => ({ ok: true }),
    );

    app.all('/mcp', async (request, reply) => {
      reply.hijack();
      await mcp.handleStreamableHttpRequest(request.raw, reply.raw, request.body);
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const httpClient = new Client({ name: 'spike-http-client', version: '0.1.0' });
    try {
      const pingRes = await fetch(`${address}/ping`);
      expect(pingRes.status).toBe(200);
      expect(await pingRes.json()).toEqual({ ok: true });

      const transport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`));
      await httpClient.connect(transport);

      const list = await httpClient.listTools();
      expect(list.tools[0]).toMatchObject({
        title: 'Echo a greeting',
        annotations: { readOnlyHint: true, destructiveHint: false },
      });
      expect(list.tools.map((t) => t.name)).toContain('spike.echo');

      const called = await httpClient.callTool({
        name: 'spike.echo',
        arguments: { greeting: 'hello-http' },
      });
      expect(called.isError).not.toBe(true);
      expect(called.structuredContent).toEqual({ echo: 'hello-http' });
    } finally {
      await httpClient.close();
      await app.close();
      await mcp.close();
    }
  });

  it('only sdk.ts imports the MCP SDK', () => {
    expect(sdkImporters(appSrc)).toEqual(WRAPPERS);

    // The engine still lists only the zod peer: the SDK stays in the application.
    const engine = readJson(join(repoRoot, 'packages', 'conversation', 'package.json'));
    const lockfile = readJson(join(repoRoot, 'package-lock.json'));
    expect(engineDependencyFindings(engine, lockfile)).toEqual([]);

    // The scan catches a planted second importer in any import form.
    for (const planted of [
      "import { McpServer } from '@modelcontextprotocol/server';\nexport { McpServer };\n",
      "export { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';\n",
      "export const load = () => import('@modelcontextprotocol/sdk');\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-mcp-sdk-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'core'));
      writeFileSync(join(dir, 'core', 'planted.ts'), planted);
      expect(sdkImporters(dir)).toEqual([join('core', 'planted.ts')]);
    }
  });
});
