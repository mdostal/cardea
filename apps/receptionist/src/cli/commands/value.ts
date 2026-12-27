// `cardea value ...` (s21-value-rating, PANT-3402, D27): thin wrappers over the value rating operations.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  valueAutonomySetOperation,
  valueAutonomyShowOperation,
  valueFeedbackMarkOperation,
  valuePolicyApplyOperation,
  valuePolicyGetOperation,
  valuePolicyProposeOperation,
  valueRatingGetOperation,
  valueRatingsListOperation,
  valueSuggestionChangeOperation,
  valueSuggestionConfirmOperation,
  valueSuggestionDropOperation,
  valueSuggestionsListOperation,
} from '../../operations/ops/value.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const value = program
    .command('value')
    .description('The value rating of each booking and mail thread, with its reasons and sources.');
  registerOperationCommand(value, valueRatingsListOperation, {
    name: 'list',
    arguments: [slug],
    options: [
      { flags: '--item <item>', field: 'item', description: 'only bookings or only threads: booking or thread' },
      { flags: '--band <band>', field: 'band', description: 'only one band: operator, together or assistant' },
    ],
  });
  registerOperationCommand(value, valueRatingGetOperation, {
    name: 'show',
    arguments: [
      slug,
      { name: 'item', field: 'item', description: 'booking or thread' },
      { name: 'id', field: 'id', description: 'the booking id or thread id, from cardea value list' },
    ],
    options: [
      {
        flags: '--connection <connection>',
        field: 'connection',
        description: 'for a thread: channel.gmail (default), or channel.gmail:<account>',
      },
      { flags: '--history', field: 'history', description: 'every earlier rating too' },
    ],
  });
  registerOperationCommand(value, valueFeedbackMarkOperation, {
    name: 'mark',
    arguments: [
      slug,
      { name: 'item', field: 'item', description: 'booking or thread' },
      { name: 'id', field: 'id', description: 'the booking id or thread id, from cardea value list' },
    ],
    options: [
      {
        flags: '--worth-it <answer>',
        field: 'worth_it',
        description: 'was the call worth it: yes or no',
      },
      {
        flags: '--connection <connection>',
        field: 'connection',
        description: 'for a thread: channel.gmail (default), or channel.gmail:<account>',
      },
    ],
  });
  const policy = value
    .command('policy')
    .description(
      "This install's value policy: who takes a booking by its number. A change is a proposal a person approves at this terminal or in the browser.",
    );
  registerOperationCommand(policy, valuePolicyGetOperation, { name: 'show' });
  const change = [
    {
      flags: '--base-revision <n>',
      field: 'base_revision',
      description: 'the revision `cardea value policy show` printed; the proposal applies only while it is active',
      parse: (v: string) => Number(v),
    },
    {
      flags: '--file <path>',
      field: 'policy',
      description: 'a JSON file holding the whole policy, in the shape `cardea value policy show --json` prints it',
      read: 'json-file',
    },
  ] as const;
  registerOperationCommand(policy, valuePolicyProposeOperation, { name: 'propose', options: [...change] });
  registerOperationCommand(policy, valuePolicyApplyOperation, { name: 'apply', options: [...change] });

  // The operator's answer to each outcome (s21-suggest-confirm, PANT-3404).
  registerOperationCommand(value, valueSuggestionsListOperation, {
    name: 'suggestions',
    arguments: [slug],
    options: [
      {
        flags: '--state <state>',
        field: 'state',
        description: 'pending (default), auto, confirmed, changed, dropped, superseded or all',
      },
    ],
  });
  const id = { name: 'id', field: 'id', description: 'the suggestion id, from cardea value suggestions' } as const;
  registerOperationCommand(value, valueSuggestionConfirmOperation, { name: 'confirm', arguments: [slug, id] });
  registerOperationCommand(value, valueSuggestionChangeOperation, {
    name: 'change',
    arguments: [slug, id],
    options: [
      { flags: '--outcome <outcome>', field: 'outcome', description: 'operator, together or assistant' },
      { flags: '--role <role>', field: 'role', description: 'for together or assistant: an outside role' },
      { flags: '--assistant <assistant>', field: 'assistant', description: 'an assistant the role allows' },
    ],
  });
  registerOperationCommand(value, valueSuggestionDropOperation, { name: 'drop', arguments: [slug, id] });

  // The autonomy ladder (s21-autonomy-ladder, PANT-3405): a raise asks a person at this terminal.
  registerOperationCommand(value, valueAutonomyShowOperation, { name: 'autonomy', arguments: [slug] });
  registerOperationCommand(value, valueAutonomySetOperation, {
    name: 'autonomy-set',
    arguments: [
      slug,
      {
        name: 'kind',
        field: 'kind',
        description: 'a request kind (buy, hire, partner, advice, pitch_to_us, other, unknown) or * for every kind',
      },
      { name: 'level', field: 'level', description: 'suggest, assistant_calls (the default) or assign_and_tell' },
    ],
  });
}
