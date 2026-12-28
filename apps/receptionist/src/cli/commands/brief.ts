// `cardea brief daily …` (PANT-3340): thin wrappers over the daily brief operations; no logic here.
import type { Command } from 'commander';
import { parseYesNo, registerOperationCommand } from '../../operations/commander.js';
import {
  briefDailySendOperation,
  briefDailySetOperation,
  briefDailyShowOperation,
} from '../../operations/ops/brief.js';

export function registerCommands(program: Command): void {
  // `cardea brief` already exists for booking research (booking.ts); hang `daily` under it.
  const brief =
    program.commands.find((command) => command.name() === 'brief') ??
    program.command('brief').description('Briefs Cardea sends the operator.');
  const daily = brief
    .command('daily')
    .description('One morning brief a day for the whole install, by email or on an operator_only channel.');
  registerOperationCommand(daily, briefDailyShowOperation, { name: 'show' });
  registerOperationCommand(daily, briefDailySendOperation, { name: 'send' });
  registerOperationCommand(daily, briefDailySetOperation, {
    name: 'set',
    options: [
      { flags: '--to <kind>', field: 'to', description: 'email, channel or off' },
      {
        flags: '--receptionist <slug>',
        field: 'receptionist',
        description: 'the receptionist whose connection sends it',
      },
      {
        flags: '--connection <key>',
        field: 'connection',
        description: 'the connection key from cardea channels list, such as channel.gmail',
      },
      { flags: '--time <HH:MM>', field: 'time', description: 'the local time it goes, such as 07:30' },
      { flags: '--zone <zone>', field: 'zone', description: 'an IANA time zone, such as Europe/Berlin' },
      {
        flags: '--missed <late|skip>',
        field: 'missed',
        description: 'after a missed time: send later that day, or skip it',
      },
      {
        flags: '--empty <send|skip>',
        field: 'empty',
        description: 'on a day with nothing: send "nothing today", or skip',
      },
      {
        flags: '--include-text <yes|no>',
        field: 'include_text',
        description: 'include caller names, message summaries and research claims (protected)',
        parse: parseYesNo,
      },
    ],
  });
}
