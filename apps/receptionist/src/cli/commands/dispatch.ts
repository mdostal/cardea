// `cardea dispatch ...` and `cardea outcomes ...` (PANT-2939, S13.10, D27): thin wrappers over the
// dispatch and outcome operations. `dispatch webhook secret` shows a secret once, so it wraps no
// operation and is listed in operations/exclusions.ts.
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runWebhookSecret } from '../../operations/interactive/webhook-secret.js';
import {
  dispatchCancelOperation,
  dispatchListOperation,
  dispatchOnePagerOperation,
  dispatchShowOperation,
  dispatchSubmitOperation,
  dispatchWebhookClearOperation,
  dispatchWebhookSetOperation,
  dispatchWebhookShowOperation,
  dispatchWorkOperation,
  outcomesListOperation,
  outcomesRecordOperation,
} from '../../operations/ops/dispatch.js';
import { formatError } from '../output.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const dispatchId = { name: 'id', field: 'id', description: 'the dispatch id, from cardea dispatch list' } as const;

export function registerCommands(program: Command): void {
  const dispatch = program
    .command('dispatch')
    .description('Lists of people a pipeline product handed a receptionist to message: submit, review, cancel.');
  registerOperationCommand(dispatch, dispatchSubmitOperation, {
    name: 'submit',
    arguments: [slug],
    options: [
      {
        flags: '--file <file>',
        field: 'list',
        description: 'the list (JSON): source, channel, reason, subject, wording, context and people',
        read: 'json-file',
      },
    ],
  });
  registerOperationCommand(dispatch, dispatchOnePagerOperation, {
    name: 'one-pager',
    arguments: [slug, { name: 'to', field: 'to', description: 'the email address of the person who wants to partner' }],
    options: [
      { flags: '--name <name>', field: 'name', description: 'their name, for the greeting' },
      { flags: '--connection <connection>', field: 'connection', description: 'the mail connection to draft on' },
      { flags: '--subject <subject>', field: 'subject', description: 'your own subject line' },
      {
        flags: '--wording-file <file>',
        field: 'wording',
        description: 'your own wording; {name} becomes their name',
        read: 'text',
      },
    ],
  });
  registerOperationCommand(dispatch, dispatchListOperation, {
    name: 'list',
    arguments: [slug],
    options: [{ flags: '--limit <n>', field: 'limit', description: 'at most this many dispatches', parse: Number }],
  });
  registerOperationCommand(dispatch, dispatchShowOperation, { name: 'show', arguments: [slug, dispatchId] });
  registerOperationCommand(dispatch, dispatchCancelOperation, { name: 'cancel', arguments: [slug, dispatchId] });
  registerOperationCommand(dispatch, dispatchWorkOperation, { name: 'work', arguments: [slug] });

  const webhook = dispatch.command('webhook').description('Send each outcome to an address, signed.');
  registerOperationCommand(webhook, dispatchWebhookShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(webhook, dispatchWebhookSetOperation, {
    name: 'set',
    arguments: [
      slug,
      { name: 'url', field: 'url', description: 'where to post outcomes: https, or http on this machine' },
    ],
  });
  registerOperationCommand(webhook, dispatchWebhookClearOperation, { name: 'clear', arguments: [slug] });
  webhook
    .command('secret')
    .description('Show the signing secret of the webhook once, at a terminal only.')
    .argument('<slug>', slug.description)
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (name: string, flags: { home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runWebhookSecret(
          { ...flags, slug: name },
          { env: runtime.env, isTerminal: runtime.isTerminal === true, write: runtime.stdout },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });

  const outcomes = program.command('outcomes').description('What happened to the people of the dispatches.');
  registerOperationCommand(outcomes, outcomesListOperation, {
    name: 'list',
    arguments: [slug],
    options: [
      { flags: '--since <time>', field: 'since', description: 'only outcomes at or after this date and time' },
      { flags: '--after <seq>', field: 'after', description: 'only outcomes after this cursor', parse: Number },
      { flags: '--dispatch <id>', field: 'dispatch', description: 'only this dispatch' },
      { flags: '--kind <kind>', field: 'kind', description: 'only this kind, such as replied' },
      { flags: '--limit <n>', field: 'limit', description: 'at most this many outcomes', parse: Number },
    ],
  });
  registerOperationCommand(outcomes, outcomesRecordOperation, {
    name: 'add',
    arguments: [
      slug,
      { name: 'person', field: 'person', description: 'the person id, from cardea dispatch show' },
      { name: 'kind', field: 'kind', description: 'booked, opted_out, flagged_scam or handover_notes' },
    ],
    options: [
      { flags: '--notes <text>', field: 'notes', description: 'notes for a warm handover' },
      {
        flags: '--wait-until <day>',
        field: 'wait_until',
        description: 'with handover_notes: they asked to wait until this day (YYYY-MM-DD)',
      },
    ],
  });
}
