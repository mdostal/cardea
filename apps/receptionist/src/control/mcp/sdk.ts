import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable, Writable } from 'node:stream';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/server';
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
  title: string;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  description: string;
  inputSchema: TInput;
  outputSchema?: TOutput;
  handler: (input: z.infer<TInput>) => Promise<McpToolResult>;
  /** Whether clients see and may call the tool now, asked again after every call; left out, always. */
  available?: () => boolean;
}

/** A ready-made request a person can pick in their client: one fixed text, never built from data. */
export interface McpPromptDefinition {
  name: string;
  title: string;
  description: string;
  text(): string;
}

/** A fixed Markdown page a client can read. */
export interface McpResourceDefinition {
  name: string;
  uri: string;
  title: string;
  description: string;
  text(): string;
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
  registerPrompt(prompt: McpPromptDefinition): void;
  registerResource(resource: McpResourceDefinition): void;
  connectStdio(streams?: { stdin?: Readable; stdout?: Writable }): Promise<McpStdioHandle>;
  handleStreamableHttpRequest(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void>;
  close(): Promise<void>;
}

interface StoredTool {
  name: string;
  title: string;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  description: string;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  handler: (input: unknown) => Promise<McpToolResult>;
  available?: () => boolean;
}

interface Offered {
  tools: readonly StoredTool[];
  prompts: readonly McpPromptDefinition[];
  resources: readonly McpResourceDefinition[];
}

const MARKDOWN = 'text/markdown';

function buildSdkServer(info: McpServerInfo, { tools, prompts, resources }: Offered): McpServer {
  const server = new McpServer(
    { name: info.name, version: info.version },
    {
      capabilities: { tools: { listChanged: true } },
      ...(info.instructions === undefined ? {} : { instructions: info.instructions }),
      // Many tools can become available at once; the client is told once.
      debouncedNotificationMethods: ['notifications/tools/list_changed'],
    },
  );
  const held: { registered: RegisteredTool; available: () => boolean }[] = [];
  const offerAvailable = () => {
    for (const { registered, available } of held) {
      const now = available();
      if (now !== registered.enabled) registered.update({ enabled: now });
    }
  };
  for (const tool of tools) {
    const registered = server.registerTool(
      tool.name,
      {
        title: tool.title,
        annotations: tool.annotations,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      },
      async (args: unknown) => {
        const result = await tool.handler(args);
        offerAvailable();
        return { ...result };
      },
    );
    if (tool.available !== undefined) held.push({ registered, available: tool.available });
  }
  offerAvailable();
  for (const { name, title, description, text } of prompts) {
    server.registerPrompt(name, { title, description }, () => ({
      messages: [{ role: 'user', content: { type: 'text', text: text() } }],
    }));
  }
  for (const { name, uri, title, description, text } of resources) {
    server.registerResource(name, uri, { title, description, mimeType: MARKDOWN }, () => ({
      contents: [{ uri, mimeType: MARKDOWN, text: text() }],
    }));
  }
  return server;
}

export interface McpServerInfo {
  name: string;
  version: string;
  /** What a client is told as it connects; a fixed text. */
  instructions?: string;
}

/**
 * Create an MCP server wrapper. This module is the only file in `apps/receptionist/src/`
 * allowed to import `@modelcontextprotocol/*` packages (D33).
 */
export function createMcpSdkServer(info: McpServerInfo): McpServerInstance {
  const tools: StoredTool[] = [];
  const prompts: McpPromptDefinition[] = [];
  const resources: McpResourceDefinition[] = [];
  const build = () => buildSdkServer(info, { tools, prompts, resources });
  const activeClosers = new Set<() => Promise<void>>();

  return {
    registerTool(tool) {
      tools.push({
        name: tool.name,
        title: tool.title,
        annotations: tool.annotations,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        handler: tool.handler as (input: unknown) => Promise<McpToolResult>,
        ...(tool.available === undefined ? {} : { available: tool.available }),
      });
    },

    registerPrompt(prompt) {
      prompts.push(prompt);
    },

    registerResource(resource) {
      resources.push(resource);
    },

    async connectStdio(streams) {
      const server = build();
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
      const server = build();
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
