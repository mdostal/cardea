// `cardea calls …`: thin wrappers over the calls operations (s1-call-records-ops).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { callsEventsFollow, callsEventsOperation, callsLiveListOperation } from '../../operations/ops/call-events.js';
import {
  callsCompareOperation,
  callsListOperation,
  callsNotesOperation,
  callsShowOperation,
} from '../../operations/ops/calls.js';
import { callsActionsSendOperation } from '../../operations/ops/calls-actions.js';
import {
  callsImproveAcceptOperation,
  callsImproveApplyOperation,
  callsImproveListOperation,
  callsImproveOperation,
  callsImproveUndoOperation,
} from '../../operations/ops/calls-improve.js';
import { callsItemsOperation, callsItemsTickOperation } from '../../operations/ops/calls-items.js';
import { callsArchiveOperation, callsLabelOperation } from '../../operations/ops/calls-label.js';
import { callsJudgeOperation, callsScoreOperation } from '../../operations/ops/calls-judge.js';
import {
  callsLiveEndOperation,
  callsLiveForwardOperation,
  callsLiveReleaseOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
} from '../../operations/ops/calls-live.js';
import {
  callsRecordingFetchOperation,
  callsRecordingStartOperation,
  callsRecordingStopOperation,
} from '../../operations/ops/calls-recording.js';
import {
  callsReviewExportOperation,
  callsReviewOperation,
  callsReviewsOperation,
} from '../../operations/ops/calls-review.js';

const sessionArg = {
  name: 'id',
  field: 'session_id',
  description: 'the live session id, from cardea calls live',
} as const;
const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const repeated = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

export function registerCommands(program: Command): void {
  const calls = program
    .command('calls')
    .description(
      "Read a receptionist's call records, live calls and call events; steer a live call; stop or start its recording.",
    );
  registerOperationCommand(calls, callsCompareOperation, {
    name: 'compare',
    arguments: [{ name: 'id', field: 'id', description: 'recorded call id' }],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
    ],
  });
  registerOperationCommand(calls, callsRecordingFetchOperation, {
    name: 'recording',
    arguments: [{ name: 'id', field: 'id', description: 'recorded call id' }],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      { flags: '--out <file>', field: 'out', description: 'the file to write the audio to (created private)' },
    ],
  });
  for (const [name, operation] of [
    ['judge', callsJudgeOperation],
    ['score', callsScoreOperation],
  ] as const) {
    registerOperationCommand(calls, operation, {
      name,
      arguments: [{ name: 'id', field: 'id', description: 'the call id, from cardea calls list' }],
      options: [
        { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      ],
    });
  }
  const slugOption = {
    flags: '--slug <slug>',
    field: 'slug',
    description: 'receptionist (required for multiple receptionists)',
  };
  registerOperationCommand(calls, callsImproveOperation, {
    name: 'improve',
    arguments: [{ name: 'id', field: 'id', description: 'the scored call id, from cardea calls list' }],
    options: [slugOption],
  });
  registerOperationCommand(calls, callsImproveListOperation, { name: 'improve-list', options: [slugOption] });
  registerOperationCommand(calls, callsImproveAcceptOperation, {
    name: 'improve-accept',
    arguments: [
      { name: 'proposal', field: 'proposal', description: 'the proposal id, from cardea calls improve-list' },
    ],
    options: [slugOption],
  });
  registerOperationCommand(calls, callsImproveUndoOperation, {
    name: 'improve-undo',
    arguments: [{ name: 'version', field: 'version', description: 'the change id, from cardea calls improve-list' }],
    options: [slugOption],
  });
  registerOperationCommand(calls, callsImproveApplyOperation, {
    name: 'improve-apply',
    arguments: [
      { name: 'file', field: 'changes', description: 'a YAML file with slug and changes', read: 'yaml-input' },
    ],
  });
  registerOperationCommand(calls, callsNotesOperation, {
    name: 'notes',
    arguments: [{ name: 'id', field: 'id', description: 'recorded call id' }],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
    ],
  });
  registerOperationCommand(calls, callsActionsSendOperation, {
    name: 'send-actions',
    arguments: [{ name: 'id', field: 'id', description: 'recorded call id' }],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      {
        flags: '--actions <places>',
        field: 'actions',
        description: 'the items to send by place, 0 first, such as 0,2',
      },
    ],
  });
  registerOperationCommand(calls, callsItemsOperation, {
    name: 'items',
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      { flags: '--id <id>', field: 'id', description: "one recorded call's items; every call's without it" },
      { flags: '--done', field: 'done', description: 'include items already done' },
      {
        flags: '--limit <n>',
        field: 'limit',
        description: 'at most this many items (1-500, default 100)',
        parse: Number,
      },
    ],
  });
  registerOperationCommand(calls, callsItemsTickOperation, {
    name: 'tick',
    arguments: [
      { name: 'id', field: 'id', description: 'recorded call id' },
      { name: 'index', field: 'index', description: 'the item by its place, 0 first, from cardea calls items' },
    ],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      { flags: '--undo', field: 'undo', description: 'mark it not done again' },
    ],
  });
  registerOperationCommand(calls, callsLabelOperation, {
    name: 'label',
    arguments: [
      { name: 'id', field: 'id', description: 'recorded call id' },
      { name: 'label', field: 'label', description: 'real, test or spam; none clears the mark' },
    ],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
    ],
  });
  registerOperationCommand(calls, callsArchiveOperation, {
    name: 'archive',
    arguments: [{ name: 'id', field: 'id', description: 'recorded call id' }],
    options: [
      { flags: '--slug <slug>', field: 'slug', description: 'receptionist (required for multiple receptionists)' },
      { flags: '--undo', field: 'undo', description: 'put it back in the list' },
    ],
  });
  registerOperationCommand(calls, callsListOperation, { name: 'list', arguments: [slugArg] });
  registerOperationCommand(calls, callsShowOperation, {
    name: 'show',
    arguments: [slugArg, { name: 'id', field: 'id', description: 'the call id, from cardea calls list' }],
  });
  registerOperationCommand(calls, callsReviewOperation, {
    name: 'review',
    arguments: [slugArg, { name: 'id', field: 'id', description: 'the call id, from cardea calls list' }],
    options: [
      { flags: '--rating <rating>', field: 'rating', description: 'good or needs_work' },
      { flags: '--note <text>', field: 'note', description: 'review note' },
      { flags: '--tags <tags>', field: 'tags', description: 'comma-separated tags (pitch,booking,memory,tone)' },
      {
        flags: '--areas <scores>',
        field: 'areas',
        description: 'your own score per scorecard area, 0 to 100, e.g. manner=40,ending=90',
      },
    ],
  });
  registerOperationCommand(calls, callsReviewsOperation, {
    name: 'reviews',
    arguments: [slugArg],
    options: [
      { flags: '--rating <rating>', field: 'rating', description: 'filter by good or needs_work' },
      { flags: '--tag <tag>', field: 'tag', description: 'filter by tag (pitch, booking, memory, tone)' },
      { flags: '--limit <n>', field: 'limit', description: 'at most this many reviews' },
    ],
  });
  registerOperationCommand(calls, callsReviewExportOperation, {
    name: 'review-export',
    arguments: [slugArg, { name: 'id', field: 'id', description: 'the reviewed call id' }],
    options: [
      { flags: '--to <file>', field: 'to', description: 'write the fixture to this local file path' },
      { flags: '--name <title>', field: 'name', description: 'optional name for the exported conversation fixture' },
      {
        flags: '--expect-outcome <outcome>',
        field: 'expect_outcome',
        description: 'the outcome the call should have had (forwarded, message_taken or ended); needed for needs_work',
      },
      {
        flags: '--reply-contains <text>',
        field: 'reply_contains',
        description: 'text the transcript must hold; repeat for more',
        parse: repeated,
      },
      {
        flags: '--reply-excludes <text>',
        field: 'reply_excludes',
        description: 'text the receptionist must never say; repeat for more',
        parse: repeated,
      },
    ],
  });
  registerOperationCommand(calls, callsLiveListOperation, { name: 'live', arguments: [slugArg] });
  registerOperationCommand(calls, callsEventsOperation, {
    name: 'events',
    arguments: [
      slugArg,
      { name: 'id', field: 'session_id', description: 'the live session or call id, from cardea calls live or list' },
    ],
    options: [
      { flags: '--after-seq <n>', field: 'after_seq', description: 'only events after this sequence number' },
      { flags: '--limit <n>', field: 'limit', description: 'at most this many events (1-500, default 50)' },
      { flags: '--wait-ms <ms>', field: 'wait_ms', description: 'wait up to this long for a new event (max 20000)' },
    ],
    follow: { flags: '--follow', description: 'keep reading new events until the call ends', ...callsEventsFollow },
  });
  registerOperationCommand(calls, callsRecordingStopOperation, {
    name: 'recording-stop',
    arguments: [slugArg, sessionArg],
  });
  registerOperationCommand(calls, callsRecordingStartOperation, {
    name: 'recording-start',
    arguments: [slugArg, sessionArg],
  });
  registerOperationCommand(calls, callsLiveSayOperation, {
    name: 'say',
    arguments: [slugArg, sessionArg, { name: 'line', field: 'line', description: 'the line to speak, in quotes' }],
  });
  registerOperationCommand(calls, callsLiveTakeOperation, { name: 'take', arguments: [slugArg, sessionArg] });
  registerOperationCommand(calls, callsLiveReleaseOperation, { name: 'release', arguments: [slugArg, sessionArg] });
  registerOperationCommand(calls, callsLiveForwardOperation, {
    name: 'forward',
    arguments: [slugArg, sessionArg],
    options: [
      { flags: '--target <id>', field: 'target_id', description: 'a configured forward target (default: the first)' },
    ],
  });
  registerOperationCommand(calls, callsLiveEndOperation, { name: 'end', arguments: [slugArg, sessionArg] });
}
