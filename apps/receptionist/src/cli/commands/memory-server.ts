// `cardea memory-server [--file <path>]`: runs the bundled file-backed MCP memory server over stdio (D45, M5-07).
import type { Command } from 'commander';
import { serveMemoryStdio } from '../../adapters/memory/mcp/bundled-server.js';

export function registerCommands(program: Command): void {
  program
    .command('memory-server')
    .description('Run Cardea’s bundled file-backed MCP memory server over stdio.')
    .option('--file <path>', 'JSON file where the memory graph is stored')
    .action(async (opts: { file?: string }) => {
      await serveMemoryStdio({ filePath: opts.file });
    });
}
