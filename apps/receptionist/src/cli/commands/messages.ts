// `cardea messages …`: thin wrappers over the messages operations (s1-call-records-ops).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  messagesListOperation,
  messagesMarkReadOperation,
  messagesShowOperation,
} from '../../operations/ops/messages.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const idArg = { name: 'id', field: 'id', description: 'the message id, from cardea messages list' } as const;

export function registerCommands(program: Command): void {
  const messages = program.command('messages').description("Read a receptionist's messages.");
  registerOperationCommand(messages, messagesListOperation, {
    name: 'list',
    arguments: [slugArg],
    options: [{ flags: '--unread', field: 'unread', description: 'only messages not yet read' }],
  });
  registerOperationCommand(messages, messagesShowOperation, { name: 'show', arguments: [slugArg, idArg] });
  registerOperationCommand(messages, messagesMarkReadOperation, { name: 'read', arguments: [slugArg, idArg] });
}
