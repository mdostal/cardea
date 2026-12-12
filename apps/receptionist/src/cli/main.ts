#!/usr/bin/env node
// Only node-version.js is imported statically: the Node check must run before any module that may need a newer Node
// (the SQLite driver arrives later), so everything else is loaded with a dynamic import after it passes.
import { checkNodeVersion, MIN_NODE_VERSION } from './node-version.js';

const check = checkNodeVersion(process.versions.node, MIN_NODE_VERSION);
if (!check.ok) {
  process.stderr.write(`${check.message}\n`);
  process.exit(1);
}

const { Command } = await import('commander');
const { version } = await import('../core/version.js');

const program = new Command('cardea').description('Cardea, the AI receptionist.');

program
  .command('version')
  .description('Print the Cardea version.')
  .action(() => {
    process.stdout.write(`${version}\n`);
  });

program
  .command('start')
  .description('Start the operator service (GET /health on CARDEA_HOST:CARDEA_PORT, default 127.0.0.1:8752).')
  .action(async () => {
    const { startOperatorService } = await import('../core/main.js');
    const server = await startOperatorService();
    const stop = () => {
      void server.close().then(() => process.exit(0));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

await program.parseAsync(process.argv);
