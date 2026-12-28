// The `memory.mcp` descriptor (D18, D33, D45, M5-07): strict settings, bundled or custom stdio
// server, wizard steps + server check, doctor check (tools, features, queue/dropped counts).
import { join } from 'node:path';
import type { AdapterDescriptor, DoctorFinding, MemoryFeatures, ScopeStorage, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import {
  createMcpMemoryAdapter,
  detectMcpFeatures,
  type McpAuditEvent,
  type McpMemoryInstance,
  type McpToolMap,
  readMcpQueueStats,
} from './adapter.js';
import {
  connectMcpStdio,
  MCP_DEFAULT_START_TIMEOUT_MS,
  MCP_DEFAULT_TIMEOUT_MS,
  type McpClientHandle,
  type McpStdioOptions,
} from './client.js';

export const MEMORY_MCP_ID = 'memory.mcp';

export const MCP_SERVER_MODES = Object.freeze(['bundled', 'custom'] as const);

const SECRET_NAME_RE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

export const McpMemorySettingsSchema = z.strictObject({
  server: z.enum(MCP_SERVER_MODES).optional(),
  command: z.string().min(1).max(512).optional(),
  args: z.array(z.string().max(1024)).max(16).optional(),
  env_secret_names: z.array(z.string().regex(SECRET_NAME_RE)).max(16).optional(),
  tool_map: z.record(z.string(), z.string().min(1)).optional(),
  timeout_ms: z.number().int().min(100).max(60_000).optional(),
});

export type McpMemorySettings = z.infer<typeof McpMemorySettingsSchema>;

export interface McpServerCheckOk {
  readonly ok: true;
  readonly mode: 'bundled' | 'custom';
  readonly tools: readonly string[];
  readonly features: MemoryFeatures;
}

export interface McpServerCheckFail {
  readonly ok: false;
  readonly message: string;
}

export type McpServerCheckResult = McpServerCheckOk | McpServerCheckFail;

export interface MemoryMcpDescriptorOptions {
  /** Overrides how the MCP client connects (used by in-memory tests). */
  readonly connect?: (
    opts: McpStdioOptions & { scopeId: string; mode: 'bundled' | 'custom' },
  ) => Promise<McpClientHandle>;
  /** Path to the bundled CLI entry script for `server: "bundled"`. Defaults to `dist/cli/main.js`. */
  readonly bundledEntry?: string;
  /** Optional audit sink for outage / queue-drop / oversized events. */
  readonly onAudit?: (event: McpAuditEvent) => void;
  /** Optional storage reader for doctor to inspect persisted queue & dropped counts. */
  readonly doctorStorage?: () => ScopeStorage | undefined;
}

function defaultBundledEntry(): string {
  // Resolved relative to this module at runtime: dist/adapters/memory/mcp/descriptor.js -> dist/cli/main.js
  return new URL('../../../cli/main.js', import.meta.url).pathname;
}

function resolveStdioCommand(
  settings: McpMemorySettings,
  dataFilePath: string,
  env: Readonly<Record<string, string>>,
  bundledEntry?: string,
): { mode: 'bundled' | 'custom'; stdio: McpStdioOptions } {
  const mode = settings.server ?? 'bundled';
  const timeoutMs = settings.timeout_ms ?? MCP_DEFAULT_TIMEOUT_MS;
  // A configured timeout also bounds the start; otherwise starting the server gets a start's time.
  const startTimeoutMs = settings.timeout_ms ?? MCP_DEFAULT_START_TIMEOUT_MS;
  if (mode === 'bundled') {
    return {
      mode: 'bundled',
      stdio: {
        command: process.execPath,
        args: [bundledEntry ?? defaultBundledEntry(), 'memory-server', '--file', dataFilePath],
        env,
        timeoutMs,
        startTimeoutMs,
      },
    };
  }
  if (settings.command === undefined || settings.command.trim().length === 0) {
    throw new Error('memory.mcp with server="custom" requires a command (executable name or absolute path).');
  }
  return {
    mode: 'custom',
    stdio: {
      command: settings.command,
      args: settings.args ?? [],
      env,
      timeoutMs,
      startTimeoutMs,
    },
  };
}

/**
 * Starts the configured MCP memory server, lists its tools, computes its `MemoryFeatures`,
 * and stops it cleanly. Used by both the wizard check step and `doctor`.
 */
export async function checkMcpMemoryServer(
  settings: McpMemorySettings,
  opts: {
    dataFilePath: string;
    env?: Readonly<Record<string, string>>;
    connect?: MemoryMcpDescriptorOptions['connect'];
    bundledEntry?: string;
  },
): Promise<McpServerCheckResult> {
  let resolved: { mode: 'bundled' | 'custom'; stdio: McpStdioOptions };
  try {
    resolved = resolveStdioCommand(settings, opts.dataFilePath, opts.env ?? {}, opts.bundledEntry);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  let client: McpClientHandle | undefined;
  try {
    client = opts.connect
      ? await opts.connect({ ...resolved.stdio, scopeId: '_check', mode: resolved.mode })
      : await connectMcpStdio(resolved.stdio);
    const listed = await client.listTools(resolved.stdio.timeoutMs);
    const tools = listed.map((t) => t.name);
    const features = detectMcpFeatures(tools, settings.tool_map as McpToolMap | undefined);
    return { ok: true, mode: resolved.mode, tools, features };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      return {
        ok: false,
        message: `The MCP memory server command "${resolved.stdio.command}" does not exist or could not be found.`,
      };
    }
    return {
      ok: false,
      message: `Could not connect to the MCP memory server: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (client !== undefined) {
      await client.close().catch(() => {});
    }
  }
}

const SERVER_STEP: WizardStep = {
  id: 'server',
  title: 'Memory program',
  help: 'Which memory program Cardea talks to. Not sure? Keep the one that comes with Cardea.',
  fields: [
    { name: 'server', label: 'Server', kind: 'choice', required: true, choices: MCP_SERVER_MODES },
    { name: 'command', label: 'Command (for custom server)', kind: 'text', required: false },
    { name: 'args', label: 'Arguments (comma-separated, optional)', kind: 'text', required: false },
    { name: 'SERVER_SECRET', label: 'Optional secret for custom server', kind: 'secret', required: false },
  ],
  check(answers) {
    const mode = answers.server ?? 'bundled';
    if (typeof mode !== 'string' || !(MCP_SERVER_MODES as readonly string[]).includes(mode)) {
      return `Choose one of: ${MCP_SERVER_MODES.join(', ')}.`;
    }
    if (mode === 'custom') {
      const cmd = answers.command;
      if (typeof cmd !== 'string' || cmd.trim().length === 0) {
        return 'Give the executable name or absolute path for the custom MCP memory server.';
      }
    }
    return undefined;
  },
};

/** Builds the `memory.mcp` adapter descriptor. */
export function createMemoryMcpDescriptor(opts: MemoryMcpDescriptorOptions = {}): AdapterDescriptor<'memory'> {
  const descriptor: AdapterDescriptor<'memory'> = {
    descriptorVersion: 1,
    id: MEMORY_MCP_ID,
    capability: 'memory',
    title: 'MCP memory server',
    summary: 'Uses any local MCP memory server over stdio as the receptionist’s per-contact memory.',
    firstParty: true,
    needsStorage: true,
    settingsVersion: 1,
    settingsSchema: McpMemorySettingsSchema,
    secrets: [
      {
        name: 'SERVER_SECRET',
        purpose: 'Optional secret passed to a custom MCP memory server as an environment variable.',
        required: false,
      },
    ],
    wizardSteps: [SERVER_STEP],
    doctor: async () => {
      const findings: DoctorFinding[] = [];
      const stats = await readMcpQueueStats(opts.doctorStorage?.());
      findings.push({
        level: stats.dropped > 0 ? 'warn' : 'ok',
        message: `${MEMORY_MCP_ID} write queue: ${stats.queued} queued, ${stats.dropped} dropped.`,
      });
      return findings;
    },
    create: async (scope, rawSettings): Promise<McpMemoryInstance> => {
      const settings = McpMemorySettingsSchema.parse(rawSettings ?? {});
      const env: Record<string, string> = {};
      for (const secretName of settings.env_secret_names ?? []) {
        const secret = await scope.secrets.get(secretName);
        if (secret !== undefined) {
          env[secretName] = secret.reveal();
        }
      }
      const dataFilePath = join(scope.dir, 'memory.json');
      const { mode, stdio } = resolveStdioCommand(settings, dataFilePath, env, opts.bundledEntry);
      const client = opts.connect
        ? await opts.connect({ ...stdio, scopeId: scope.id, mode })
        : await connectMcpStdio(stdio);
      const listed = await client.listTools(stdio.timeoutMs);
      const instance = createMcpMemoryAdapter({
        scopeId: scope.id,
        client,
        tools: listed.map((t) => t.name),
        toolMap: settings.tool_map as McpToolMap | undefined,
        storage: scope.storage,
        timeoutMs: stdio.timeoutMs,
        onAudit: opts.onAudit,
      });
      // Drain any writes that were persisted in `adapter_kv` before a restart.
      await instance.flushQueue();
      return instance;
    },
  };
  return Object.freeze(descriptor);
}

/** The shipped `memory.mcp` adapter descriptor. */
export const memoryMcp: AdapterDescriptor<'memory'> = createMemoryMcpDescriptor();
