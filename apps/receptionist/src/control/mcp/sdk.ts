import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable, Writable } from 'node:stream';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';

/** Result returned by an MCP tool handler registered through this wrapper. */
export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** Definition of one MCP tool registered on an {@link McpServerInstance}. */
export interface McpToolDefinition<
  TInput extends z.ZodType = z.ZodType,
  TOutput extends z.ZodType | undefined = z.ZodType | undefined,
> {
  name: string;
  description: string;
  inputSchema: TInput;
  outputSchema?: TOutput;
  handler: (input: z.infer<TInput>) => Promise<McpToolResult>;
}

/** Handle returned when connecting an MCP server over stdio. */
export interface McpStdioHandle {
  close(): Promise<void>;
}

/** Operation-agnostic wrapper around the official MCP TypeScript SDK. */
export interface McpServerInstance {
  registerTool<TInput extends z.ZodType, TOutput extends z.ZodType | undefined = undefined>(
    tool: McpToolDefinition<TInput, TOutput>,
  ): void;
  connectStdio(streams?: { stdin?: Readable; stdout?: Writable }): Promise<McpStdioHandle>;
  handleStreamableHttpRequest(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void>;
  close(): Promise<void>;
}

interface StoredTool {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  handler: (input: unknown) => Promise<McpToolResult>;
}

function buildSdkServer(info: { name: string; version: string }, tools: StoredTool[]): McpServer {
  const server = new McpServer(info, { capabilities: { tools: {} } });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      },
      async (args: unknown) => {
        const result = await tool.handler(args);
        return { ...result };
      },
    );
  }
  return server;
}

/**
 * Create an MCP server wrapper. This module is the only file in `apps/receptionist/src/`
 * allowed to import `@modelcontextprotocol/*` packages (D33).
 */
export function createMcpSdkServer(info: { name: string; version: string }): McpServerInstance {
  const tools: StoredTool[] = [];
  const activeClosers = new Set<() => Promise<void>>();

  return {
    registerTool(tool) {
      tools.push({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        handler: tool.handler as (input: unknown) => Promise<McpToolResult>,
      });
    },

    async connectStdio(streams) {
      const server = buildSdkServer(info, tools);
      const transport = new StdioServerTransport(streams?.stdin, streams?.stdout);
      await server.connect(transport);
      const close = async () => {
        activeClosers.delete(close);
        await server.close();
      };
      activeClosers.add(close);
      return { close };
    },

    async handleStreamableHttpRequest(req, res, parsedBody) {
      const server = buildSdkServer(info, tools);
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      try {
        await transport.handleRequest(req, res, parsedBody);
      } finally {
        await server.close();
      }
    },

    async close() {
      for (const closer of [...activeClosers]) {
        await closer();
      }
    },
  };
}
