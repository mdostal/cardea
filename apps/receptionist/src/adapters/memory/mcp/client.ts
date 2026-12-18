// The ONE file of the memory adapter allowed to import `@modelcontextprotocol/client` (D33, M5.55).
// Wraps the MCP client over a strict stdio child process (no shell, narrow env) or an injected Transport.
import { type ChildProcess, spawn } from 'node:child_process';
import { Client, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';

/** Hard cap on the serialized byte length of a single MCP tool result (256 KB). */
export const MCP_MAX_RESULT_BYTES = 256 * 1024;

/** Hard cap on the number of entities accepted from a single MCP tool result. */
export const MCP_MAX_ENTITIES_PER_CALL = 500;

/** Default per-call timeout in milliseconds. */
export const MCP_DEFAULT_TIMEOUT_MS = 5_000;
/**
 * How long a stdio memory server may take to start and answer the handshake when no timeout is
 * configured. Starting a process is not a call: on a busy machine Node alone can take longer than a
 * call's limit to load (PANT-2998).
 */
export const MCP_DEFAULT_START_TIMEOUT_MS = 30_000;

export interface McpToolInfo {
  readonly name: string;
  readonly description?: string;
}

export interface McpToolCallResult {
  readonly isError: boolean;
  readonly text: string;
  readonly structuredContent?: unknown;
}

export class McpResultTooLargeError extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super(`MCP tool result exceeded ${MCP_MAX_RESULT_BYTES} bytes (got ${bytes})`);
    this.name = 'McpResultTooLargeError';
    this.bytes = bytes;
  }
}

export class McpTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`MCP server did not respond within ${timeoutMs}ms`);
    this.name = 'McpTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export interface McpClientHandle {
  listTools(timeoutMs?: number): Promise<readonly McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpToolCallResult>;
  close(): Promise<void>;
  readonly pid?: number;
}

export interface McpStdioOptions {
  readonly command: string;
  readonly args?: readonly string[];
  /** Exact environment passed to the child process. Nothing is inherited from `process.env`. */
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  /** Limit for starting the server and the handshake; `timeoutMs` when not given. */
  readonly startTimeoutMs?: number;
}

/**
 * Strict stdio JSON-RPC client transport: spawns the server directly (`shell: false`), passes ONLY
 * the provided `env` map (never inheriting `process.env`), and waits for the child to exit on `close()`.
 */
class StrictStdioTransport implements Transport {
  private child: ChildProcess | undefined;
  private buffer = '';
  private closed = false;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(private readonly opts: McpStdioOptions) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(): Promise<void> {
    if (this.child !== undefined) {
      throw new Error('StrictStdioTransport already started');
    }
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.command, [...(this.opts.args ?? [])], {
        env: { ...(this.opts.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        cwd: this.opts.cwd,
      });
      this.child = child;

      let settled = false;
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this.onerror?.(err);
        }
      });

      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      child.on('close', () => {
        this.child = undefined;
        if (!this.closed) {
          this.closed = true;
          this.onclose?.();
        }
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        this.buffer += chunk;
        let nl = this.buffer.indexOf('\n');
        while (nl !== -1) {
          const line = this.buffer.slice(0, nl).replace(/\r$/, '');
          this.buffer = this.buffer.slice(nl + 1);
          if (line.length > 0) {
            try {
              const msg = JSON.parse(line) as JSONRPCMessage;
              this.onmessage?.(msg);
            } catch (err) {
              this.onerror?.(err instanceof Error ? err : new Error(String(err)));
            }
          }
          nl = this.buffer.indexOf('\n');
        }
      });

      // Drain stderr so the child never blocks on a full pipe buffer.
      child.stderr?.resume();
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.child?.stdin === undefined || this.child.stdin === null || this.child.stdin.destroyed) {
      throw new Error('MCP server stdin is not open');
    }
    const line = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      this.child?.stdin?.write(line, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const child = this.child;
    if (child === undefined) return;
    this.child = undefined;

    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(killTimer);
        resolve();
      };
      child.once('exit', done);
      child.once('close', done);

      try {
        child.stdin?.end();
      } catch {
        // Ignore already-closed stdin.
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore if already exited.
      }

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
        resolve();
      }, 2_000);
      killTimer.unref();
    });
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new McpTimeoutError(timeoutMs));
    }, timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function extractResultText(result: unknown): McpToolCallResult {
  if (typeof result !== 'object' || result === null) {
    return { isError: true, text: '' };
  }
  const obj = result as Record<string, unknown>;
  const isError = obj.isError === true;
  const parts: string[] = [];
  if (Array.isArray(obj.content)) {
    for (const item of obj.content) {
      if (typeof item === 'object' && item !== null && (item as Record<string, unknown>).type === 'text') {
        const text = (item as Record<string, unknown>).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
  }
  const text = parts.join('\n');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MCP_MAX_RESULT_BYTES) {
    throw new McpResultTooLargeError(bytes);
  }
  if (obj.structuredContent !== undefined) {
    const scBytes = Buffer.byteLength(JSON.stringify(obj.structuredContent), 'utf8');
    if (scBytes > MCP_MAX_RESULT_BYTES) {
      throw new McpResultTooLargeError(scBytes);
    }
  }
  return { isError, text, structuredContent: obj.structuredContent };
}

function wrapClient(client: Client, defaultTimeoutMs: number, getPid?: () => number | undefined): McpClientHandle {
  return {
    get pid() {
      return getPid?.();
    },
    async listTools(timeoutMs = defaultTimeoutMs): Promise<readonly McpToolInfo[]> {
      const res = await withTimeout(client.listTools(), timeoutMs);
      return res.tools.map((t) => ({
        name: t.name,
        ...(t.description !== undefined ? { description: t.description } : {}),
      }));
    },
    async callTool(
      name: string,
      args: Record<string, unknown>,
      timeoutMs = defaultTimeoutMs,
    ): Promise<McpToolCallResult> {
      const res = await withTimeout(client.callTool({ name, arguments: args }), timeoutMs);
      return extractResultText(res);
    },
    async close(): Promise<void> {
      await client.close();
    },
  };
}

/** Connects an MCP client to a local stdio server process (no shell, narrow env). */
export async function connectMcpStdio(opts: McpStdioOptions): Promise<McpClientHandle> {
  const timeoutMs = opts.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
  const transport = new StrictStdioTransport(opts);
  const client = new Client({ name: 'cardea-memory-mcp', version: '0.1.0' });
  try {
    await withTimeout(client.connect(transport), opts.startTimeoutMs ?? timeoutMs);
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
  return wrapClient(client, timeoutMs, () => transport.pid);
}

/** Connects an MCP client over an already-constructed transport (used by in-memory tests). */
export async function connectMcpTransport(
  transport: Transport,
  opts: { timeoutMs?: number } = {},
): Promise<McpClientHandle> {
  const timeoutMs = opts.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
  const client = new Client({ name: 'cardea-memory-mcp', version: '0.1.0' });
  await withTimeout(client.connect(transport), timeoutMs);
  return wrapClient(client, timeoutMs);
}
