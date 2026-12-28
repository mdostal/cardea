// `cardea mcp`: serves the operations registry as MCP tools over stdio (B6b.13).
// Wraps no operation because it owns the transport process (operations/exclusions.ts).
import type { Command } from 'commander';
import { registerProcessCommand } from '../../operations/commander.js';

const SCOPES = new Set(['read', 'write', 'full']);

export function registerCommands(program: Command): void {
  const command = registerProcessCommand(
    program,
    {
      name: 'mcp',
      description:
        'Serve the operations registry as MCP tools over stdio (default scope: read). An empty home is served too: setup.overview says how to set it up.',
    },
    async ({ runtime, home }) => {
      const rawScope = command.opts<{ scope?: string }>().scope ?? 'read';
      if (!SCOPES.has(rawScope)) {
        runtime.stderr(`Invalid --scope "${rawScope}". Expected read, write or full.\n`);
        runtime.setExitCode(1);
        return;
      }
      if (runtime.startMcp === undefined) throw new Error('This program cannot start the MCP server.');
      const exitCode = await runtime.startMcp(home, rawScope as 'read' | 'write' | 'full');
      if (exitCode !== 0) runtime.setExitCode(exitCode);
    },
  );
  command.option('--scope <scope>', 'MCP scope: read (default), write or full', 'read');
}
