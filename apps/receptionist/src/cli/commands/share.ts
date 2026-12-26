// `cardea share …` (s23-setting-and-approval): thin wrappers over the "improve for others" operations; no logic here
// but how a list is printed, so each file reads byte for byte.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  shareApproveOperation,
  shareDropOperation,
  shareEditOperation,
  shareListOperation,
  sharePrepareOperation,
  shareSetOperation,
} from '../../operations/ops/share.js';
import { inert } from '../output.js';

interface ListedShare {
  id: string;
  receptionist: string;
  state: string;
  kinds: string[];
  hash: string | null;
  file: string | null;
}

/** The list as a person reads it: the setting, the help, then each share with its file line by line. */
export function printShareList(output: unknown): string {
  const list = output as { on: boolean; notice: string; help: string[]; shares: ListedShare[]; next: string };
  const lines = [`Improve for others is ${list.on ? 'on' : 'off'}.`, '', ...list.help.map(inert), ''];
  const shown = list.shares.filter((share) => share.state !== 'dropped');
  if (shown.length === 0) lines.push('No shares.', '');
  for (const share of shown) {
    lines.push(
      `Share ${inert(share.id)} from ${inert(share.receptionist)}: ${share.state}, ${share.kinds.join(', ')}`,
      `hash ${share.hash ?? '-'}`,
      inert(list.notice),
      '',
      ...(share.file ?? '').replace(/\n$/, '').split('\n').map(inert),
      '',
    );
  }
  lines.push(`Next: ${inert(list.next)}`);
  return `${lines.join('\n')}\n`;
}

const id = { name: 'id', field: 'id', description: 'the share id from cardea share list' } as const;

export function registerCommands(program: Command): void {
  const share = program
    .command('share')
    .description('Improve for others: share what scored calls taught, as lessons a person reads and approves.');
  registerOperationCommand(share, shareListOperation, { name: 'list', print: printShareList });
  registerOperationCommand(share, shareSetOperation, {
    name: 'set',
    arguments: [{ name: 'on', field: 'on', description: 'on or off; switching on asks a person at this terminal' }],
  });
  registerOperationCommand(share, sharePrepareOperation, {
    name: 'prepare',
    arguments: [{ name: 'slug', field: 'slug', description: 'the receptionist whose lessons to prepare' }],
  });
  registerOperationCommand(share, shareApproveOperation, {
    name: 'approve',
    arguments: [id],
    options: [{ flags: '--hash <hash>', field: 'hash', description: 'the hash shown with the share' }],
  });
  registerOperationCommand(share, shareEditOperation, {
    name: 'edit',
    arguments: [id],
    options: [
      { flags: '--lesson <n>', field: 'lesson', description: 'the lesson to reword, counting from 1' },
      { flags: '--text <text>', field: 'text', description: 'the new wording' },
    ],
  });
  registerOperationCommand(share, shareDropOperation, { name: 'drop', arguments: [id] });
}
