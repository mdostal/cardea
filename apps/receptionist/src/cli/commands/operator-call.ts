// `cardea operator-call update|start|show` (PANT-3665): thin wrappers over the `operator.*` operations. The phone
// number and its code are set by a signed-in person on the page, never here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  operatorCallShowOperation,
  operatorCallStartOperation,
  operatorUpdateSetOperation,
} from '../../operations/ops/operator-call.js';

export function registerCommands(program: Command): void {
  const call = program
    .command('operator-call')
    .description('A call Cardea places to your own confirmed phone, to tell you how the work goes.');
  registerOperationCommand(call, operatorUpdateSetOperation, {
    name: 'update',
    arguments: [
      {
        name: 'file',
        field: 'headline',
        description: 'a YAML file with headline, done, stuck, next and detail, or - for what is piped in',
        read: 'yaml-input',
        maxBytes: 65536,
      },
    ],
  });
  registerOperationCommand(call, operatorCallStartOperation, { name: 'start' });
  registerOperationCommand(call, operatorCallShowOperation, { name: 'show' });
}
