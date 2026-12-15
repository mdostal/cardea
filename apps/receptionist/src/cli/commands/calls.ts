// `cardea calls …`: thin wrappers over the calls operations (s1-call-records-ops).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { callsEventsFollow, callsEventsOperation, callsLiveListOperation } from '../../operations/ops/call-events.js';
import { callsCompareOperation, callsListOperation, callsShowOperation } from '../../operations/ops/calls.js';
import {
  callsLiveEndOperation,
  callsLiveForwardOperation,
  callsLiveReleaseOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
} from '../../operations/ops/calls-live.js';
import { callsRecordingStartOperation, callsRecordingStopOperation } from '../../operations/ops/calls-recording.js';

const sessionArg = {
  name: 'id',
  field: 'session_id',
  description: 'the live session id, from cardea calls live',
} as const;
const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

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
  registerOperationCommand(calls, callsListOperation, { name: 'list', arguments: [slugArg] });
  registerOperationCommand(calls, callsShowOperation, {
    name: 'show',
    arguments: [slugArg, { name: 'id', field: 'id', description: 'the call id, from cardea calls list' }],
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
