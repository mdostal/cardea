// `cardea memory-server [--file <path>]`: runs the bundled file-backed MCP memory server over stdio (D45, M5-07).
// Wraps no operation because it owns the stdio transport process (operations/exclusions.ts).
import type { Command } from 'commander';
import { registerProcessCommand } from '../../operations/commander.js';

export function registerCommands(program: Command): void {
  const command = registerProcessCommand(
    program,
    {
      name: 'memory-server',
      description: 'Run Cardea’s bundled file-backed MCP memory server over stdio.',
    },
    async ({ runtime }) => {
      if (runtime.startMemoryServer === undefined) {
        throw new Error('This program cannot start the bundled MCP memory server.');
      }
      const { file } = command.opts<{ file?: string }>();
      await runtime.startMemoryServer(file);
    },
  );
  command.option('--file <path>', 'JSON file where the memory graph is stored');
}
