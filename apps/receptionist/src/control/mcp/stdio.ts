import type { Readable, Writable } from 'node:stream';
import { isInitialised, notInitialised } from '../../core/init.js';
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
 * Starts the MCP stdio server after verifying that `home` is initialised.
 * Refuses before reading stdin when `home` is not initialised, naming `cardea init` on stderr
 * and writing nothing to stdout (B6b.13).
 */
export async function startMcpStdio(opts: RunMcpStdioOptions): Promise<RunMcpStdioResult> {
  const writeErr = opts.stderr ?? ((text: string) => void process.stderr.write(text));
  if (!isInitialised(opts.home)) {
    const message = `${notInitialised(opts.home)}\n`;
    writeErr(message);
    return { ok: false, exitCode: 1, message };
  }
  const server = createMcpServer(opts.ops, { home: opts.home, services: opts.services }, { scope: opts.scope });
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
