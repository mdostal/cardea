import type { Readable, Writable } from 'node:stream';
import { homeProblem, isInitialised } from '../../core/init.js';
import type { HomePath } from '../../home/resolve.js';
import type { OperationRegistry, OperationServices } from '../../operations/types.js';
import { createMcpServer, type McpScope, type McpServerHandle } from './server.js';

export interface RunMcpStdioOptions {
  home: HomePath;
  ops: OperationRegistry;
  services: OperationServices;
  scope?: McpScope;
  stdin?: Readable;
  stdout?: Writable;
  stderr?: (text: string) => void;
}

export type RunMcpStdioResult =
  { ok: true; handle: McpServerHandle; close(): Promise<void> } | { ok: false; exitCode: number; message: string };

/**
 * Starts the MCP stdio server on `home`. A home that holds no instance yet is served too (PANT-3396):
 * only the tools that need none are offered, and `setup.prepare` makes the rest available in the same
 * session. Starting creates nothing. A home that can never hold one (it is a file or a link) is refused
 * before stdin is read, on stderr, with nothing on stdout (B6b.13).
 */
export async function startMcpStdio(opts: RunMcpStdioOptions): Promise<RunMcpStdioResult> {
  const writeErr = opts.stderr ?? ((text: string) => void process.stderr.write(text));
  const problem = homeProblem(opts.home);
  if (problem !== undefined) {
    const message = `${problem}\n`;
    writeErr(message);
    return { ok: false, exitCode: 1, message };
  }
  const server = createMcpServer(
    opts.ops,
    { home: opts.home, services: opts.services },
    { scope: opts.scope, prepared: () => isInitialised(opts.home) },
  );
  const stdio = await server.connectStdio({
    ...(opts.stdin ? { stdin: opts.stdin } : {}),
    ...(opts.stdout ? { stdout: opts.stdout } : {}),
  });
  return {
    ok: true,
    handle: server,
    async close() {
      await stdio.close();
      await server.close();
    },
  };
}
