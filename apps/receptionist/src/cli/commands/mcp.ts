// `cardea mcp`: serves the operations registry as MCP tools over stdio (B6b.13).
// Wraps no operation because it owns the transport process (operations/exclusions.ts).
import type { Command } from 'commander';
import { isMcpScope, type McpScope } from '../../control/mcp/server.js';
import { startMcpStdio } from '../../control/mcp/stdio.js';
import { registerProcessCommand } from '../../operations/commander.js';

export function registerCommands(program: Command): void {
  const command = registerProcessCommand(
    program,
    {
      name: 'mcp',
      description: 'Serve the operations registry as MCP tools over stdio (default scope: read).',
    },
    async ({ runtime, home }) => {
      const rawScope = command.opts<{ scope?: string }>().scope ?? 'read';
      if (!isMcpScope(rawScope)) {
        runtime.stderr(`Invalid --scope "${rawScope}". Expected read, write or full.\n`);
        runtime.setExitCode(1);
        return;
      }
      const scope: McpScope = rawScope;
      if (runtime.startMcp !== undefined) {
        const exitCode = await runtime.startMcp(home, scope);
        if (exitCode !== 0) runtime.setExitCode(exitCode);
        return;
      }
      const result = await startMcpStdio({
        home,
        ops: runtime.registry,
        services: runtime.services,
        scope,
        stderr: runtime.stderr,
      });
      if (!result.ok) {
        runtime.setExitCode(result.exitCode);
        return;
      }
      const stop = () => {
        void result.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    },
  );
  command.option('--scope <scope>', 'MCP scope: read (default), write or full', 'read');
}
