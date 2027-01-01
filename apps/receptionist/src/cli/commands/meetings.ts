// `cardea meetings …`: thin wrappers over the meetings operations (meetings plan 4.10). The link or the
// number and digits of `join` are typed at the prompt or read from a file: never on a command line,
// which stays in the shell's history and shows in the list of processes.

import { type Command, InvalidArgumentError } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { meetingsAssistantOperation } from '../../operations/ops/assistants.js';
import {
  approve,
  editContact,
  extract,
  followUpBuild,
  followUpShow,
  list,
  reject,
} from '../../operations/ops/meeting-contacts.js';
import {
  joinerSignIn,
  joinerStatus,
  meetingsAdmitOperation,
  meetingsApproveOperation,
  meetingsDeclineOperation,
  meetingsHereOperation,
  meetingsJoinersAddOperation,
  meetingsJoinersRemoveOperation,
  meetingsJoinOperation,
  meetingsLeaveOperation,
  meetingsListOperation,
  meetingsOpenOperation,
  meetingsShowOperation,
  meetingsToolOperation,
  meetingsWaysOperation,
} from '../../operations/ops/meetings.js';
import {
  meetingsCaptureStartOperation,
  meetingsCaptureStatusOperation,
  meetingsCaptureStopOperation,
  meetingsStartOperation,
} from '../../operations/ops/meetings-capture.js';
import {
  CHAT_FILE_MAX_BYTES,
  meetingsChatImportOperation,
  meetingsChatListOperation,
  meetingsChatLiveOperation,
} from '../../operations/ops/meetings-chat.js';
import {
  meetingsCompanionOperation,
  meetingsCompanionStatusOperation,
} from '../../operations/ops/meetings-companion.js';
import {
  meetingsCompanionReplyAskOperation,
  meetingsCompanionReplyOperation,
  meetingsCompanionReplySayOperation,
  meetingsCompanionRoomLineApproveOperation,
} from '../../operations/ops/meetings-companion-replies.js';
import {
  meetingsCompanionSlackClearOperation,
  meetingsCompanionSlackSetOperation,
  meetingsCompanionSlackStatusOperation,
  meetingsCompanionSlackVerifyOperation,
} from '../../operations/ops/meetings-companion-slack.js';
import {
  meetingsCoverOperation,
  meetingsCoverReplyOperation,
  meetingsCoverSayOperation,
  meetingsCoverStatusOperation,
} from '../../operations/ops/meetings-cover.js';
import {
  meetingsFallbackDismissOperation,
  meetingsFallbackReportOperation,
  meetingsFallbackStatusOperation,
} from '../../operations/ops/meetings-fallback.js';
import {
  meetingsIntroApproveOperation,
  meetingsIntroDeclineOperation,
  meetingsModeOperation,
} from '../../operations/ops/meetings-networking.js';
import { meetingsNotesToSetOperation, meetingsNotesToShowOperation } from '../../operations/ops/meetings-notes-to.js';
import {
  meetingsPanelSetOperation,
  meetingsPanelShowOperation,
  meetingsPanelWithdrawOperation,
} from '../../operations/ops/meetings-panel.js';
import { meetingsResearchOperation } from '../../operations/ops/meetings-research.js';
import { meetingsStanceOperation, meetingsStanceStatusOperation } from '../../operations/ops/meetings-stance.js';
import { meetingsSyncOperation } from '../../operations/ops/meetings-sync.js';
import {
  meetingsTestCallCorrectOperation,
  meetingsTestCallOperation,
  meetingsTestCallResultOperation,
  meetingsTestCallsOperation,
} from '../../operations/ops/meetings-test-call.js';
import {
  meetingsTranscriptAutoOperation,
  meetingsTranscriptFetchOperation,
  meetingsTranscriptStatusOperation,
} from '../../operations/ops/meetings-transcript.js';
import {
  meetingsYoursCalendarsOperation,
  meetingsYoursChooseOperation,
  meetingsYoursListOperation,
  meetingsYoursNotesOperation,
  meetingsYoursSendOperation,
  meetingsYoursUnsendOperation,
} from '../../operations/ops/meetings-yours.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' } as const;
const adapter = {
  name: 'adapter',
  field: 'adapter',
  description: 'the id of an adapter that joins meetings, for example channel.example',
} as const;

/** `--tester "Name <name@example.com>"`: who tries the receptionist out. */
function parseTester(value: string): { name: string; email: string } {
  const match = /^\s*(.+?)\s*<\s*([^<>\s]+)\s*>\s*$/.exec(value);
  if (!match?.[1] || !match[2]) {
    throw new InvalidArgumentError(`write it as "Name <address>", not ${JSON.stringify(value)}`);
  }
  return { name: match[1], email: match[2] };
}

/** `none`, or calendar ids with commas between them. */
const calendarIds = (value: string): string[] =>
  value.trim() === 'none'
    ? []
    : value
        .split(',')
        .map((one) => one.trim())
        .filter((one) => one !== '');

export function registerCommands(program: Command): void {
  const meetings = program.command('meetings').description('See, approve, join and leave meetings.');
  registerOperationCommand(meetings, meetingsListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(meetings, meetingsSyncOperation, { name: 'sync', arguments: [slug] });
  const notesTo = meetings
    .command('notes-to')
    .description('Where the full notes of meetings are sent: to you only, by email or on an operator_only channel.');
  registerOperationCommand(notesTo, meetingsNotesToShowOperation, { name: 'show' });
  registerOperationCommand(notesTo, meetingsNotesToSetOperation, {
    name: 'set',
    options: [
      { flags: '--to <kind>', field: 'to', description: 'email, channel or off' },
      {
        flags: '--receptionist <slug>',
        field: 'receptionist',
        description: 'the receptionist whose connection sends them',
      },
      {
        flags: '--connection <key>',
        field: 'connection',
        description: 'the connection key from cardea channels list, such as channel.gmail',
      },
    ],
  });
  registerOperationCommand(meetings, meetingsShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(meetings, meetingsWaysOperation, { name: 'ways', arguments: [slug] });
  registerOperationCommand(meetings, meetingsApproveOperation, {
    name: 'approve',
    arguments: [slug, id],
    options: [
      {
        flags: '--last-call',
        field: 'last_call',
        description: 'it may take the last call your phone account holds; also for a meeting that is already planned',
      },
    ],
  });
  registerOperationCommand(meetings, meetingsDeclineOperation, { name: 'decline', arguments: [slug, id] });
  registerOperationCommand(meetings, meetingsJoinOperation, {
    name: 'join',
    arguments: [slug],
    options: [
      {
        flags: '--from <file>',
        field: 'way_in',
        description: 'a text file with the meeting link, or with the number and its digits; asked for without it',
        read: 'text',
      },
      {
        flags: '--intake <name>',
        field: 'intake',
        description: 'hold a setup interview there: ask what receptionists they want and draft them',
      },
      {
        flags: '--notes',
        field: 'notes',
        description: 'just take notes: say who it is and that it takes notes, and answer only when spoken to by name',
      },
      {
        flags: '--last-call',
        field: 'last_call',
        description: 'calling its number may take the last call your phone account holds; a caller then gets no ring',
      },
      {
        flags: '--operator-there <yes|no>',
        field: 'operator_there',
        description: 'whether you are in that meeting yourself; then it leaves the talking to you',
      },
    ],
    ask: {
      field: 'way_in',
      question: 'The meeting link, or its number and digits (+14155550100,,0000000000#): ',
      missing: 'Pass --from <file> with the meeting link or number in it, or run this in an interactive terminal.',
    },
  });
  registerOperationCommand(meetings, meetingsAdmitOperation, {
    name: 'admit',
    arguments: [slug, { name: 'name', field: 'name', description: 'exact guest display name' }],
    options: [
      { flags: '--deny', field: 'deny', description: 'deny this knock instead' },
      { flags: '--expect', field: 'expect', description: 'allow this name once if nobody is waiting under it' },
      { flags: '--id <id>', field: 'id', description: 'restrict to this running meeting' },
    ],
  });
  registerOperationCommand(meetings, meetingsToolOperation, {
    name: 'tool',
    arguments: [
      slug,
      id,
      {
        name: 'action',
        field: 'action',
        description: 'end_for_all, remove_person, remove_recorders, disruption or overstay',
      },
    ],
    options: [{ flags: '--person <name>', field: 'person', description: 'exact participant display name' }],
  });
  registerOperationCommand(meetings, meetingsHereOperation, {
    name: 'here',
    arguments: [slug, id],
    options: [{ flags: '--name <name>', field: 'name', description: 'the name on your own tile in the meeting' }],
  });
  registerOperationCommand(meetings, meetingsLeaveOperation, {
    name: 'leave',
    arguments: [slug, id],
    options: [{ flags: '--handed-over', field: 'handed_over', description: 'you are in the meeting yourself now' }],
  });
  registerOperationCommand(meetings, meetingsOpenOperation, { name: 'open', arguments: [slug, id] });
  // Test calls with a brief (PANT-3288).
  registerOperationCommand(meetings, meetingsTestCallOperation, {
    name: 'test-call',
    arguments: [slug],
    options: [
      { flags: '--start <time>', field: 'start', description: 'when it starts, an ISO 8601 time with its offset' },
      {
        flags: '--tester <who>',
        field: 'tester',
        description: 'who tries it out, as "Name <address>"',
        parse: parseTester,
      },
      { flags: '--minutes <n>', field: 'minutes', description: 'how long it takes (default 15)', parse: Number },
      {
        flags: '--rehearsal <call-id>',
        field: 'rehearsal',
        description: 'the scored call that counts as the rehearsal',
      },
      { flags: '--go-ahead', field: 'go_ahead', description: 'book it although the check or the rehearsal fails' },
    ],
  });
  registerOperationCommand(meetings, meetingsTestCallsOperation, { name: 'test-calls', arguments: [slug] });
  registerOperationCommand(meetings, meetingsTestCallResultOperation, {
    name: 'test-call-result',
    arguments: [slug, { name: 'call', field: 'call_id', description: 'the call id, from cardea calls list' }],
    options: [
      { flags: '--brief <id>', field: 'brief', description: 'the test call; default the newest without a result' },
    ],
  });
  registerOperationCommand(meetings, meetingsTestCallCorrectOperation, {
    name: 'test-call-correct',
    arguments: [
      slug,
      { name: 'brief', field: 'brief', description: 'the test call id, from cardea meetings test-calls' },
      { name: 'item', field: 'item', description: 'the thing to try, for example human' },
      { name: 'mark', field: 'mark', description: 'passed, failed or not_tried' },
    ],
  });
  // Networking mode (PANT-2766).
  registerOperationCommand(meetings, meetingsModeOperation, {
    name: 'mode',
    arguments: [slug, id, { name: 'mode', field: 'mode', description: 'networking or standard' }],
  });
  // Listen only, take part or run it (PANT-4301); the receptionist's own is `settings set <slug> meetings.stance`.
  const stance = meetings
    .command('stance')
    .description('Listen only, take part or run the meeting, for one meeting or one of your calendars.');
  const ofWhich = [
    { flags: '--id <id>', field: 'id', description: 'a meeting id' },
    { flags: '--calendar-id <id>', field: 'calendar', description: 'a calendar id of yours' },
  ];
  registerOperationCommand(stance, meetingsStanceOperation, {
    name: 'set',
    arguments: [slug],
    options: [
      ...ofWhich,
      {
        flags: '--stance <stance>',
        field: 'stance',
        description: 'notes (listen only), meeting (take part), host (run it), auto (decide), screen, or unset',
      },
      {
        flags: '--answer-to-name <on|off|unset>',
        field: 'answer_to_name',
        description: 'whether it answers its name while it only listens',
      },
      {
        flags: '--quiet <rest|now|off>',
        field: 'quiet',
        description: 'in a running meeting: quiet for the rest of it, for three minutes, or no longer',
      },
    ],
  });
  registerOperationCommand(stance, meetingsStanceStatusOperation, {
    name: 'status',
    arguments: [slug],
    options: ofWhich,
  });
  // Cover for me (s19): a meeting's own; the role's are `settings set <slug> meetings.cover.*`.
  const cover = meetings.command('cover').description('Notes only or cover for you when you are late, per meeting.');
  registerOperationCommand(cover, meetingsCoverOperation, {
    name: 'set',
    arguments: [slug, id],
    options: [
      { flags: '--mode <mode>', field: 'mode', description: "notes, cover, or unset for the role's" },
      {
        flags: '--after-minutes <n>',
        field: 'after_minutes',
        description: "whole minutes from 1 to 30 it waits for you, or unset for the role's",
        parse: (value: string) => (value === 'unset' ? value : Number(value)),
      },
    ],
  });
  registerOperationCommand(cover, meetingsCoverStatusOperation, {
    name: 'status',
    arguments: [slug],
    options: [{ flags: '--id <id>', field: 'id', description: "a meeting id; default the role's own values" }],
  });
  // Cover for me, ask first (s19-ask-first): answer the ask, or say ahead of time how it goes.
  registerOperationCommand(cover, meetingsCoverReplyOperation, {
    name: 'reply',
    arguments: [slug, id, { name: 'answer', field: 'answer', description: 'start_now, wait_5, notes_only or cancel' }],
  });
  registerOperationCommand(cover, meetingsCoverSayOperation, {
    name: 'say',
    arguments: [
      slug,
      id,
      { name: 'word', field: 'say', description: 'late (start without asking) or wait (notes only)' },
    ],
  });
  // The internal assistant sitting in (s18-sit-in): a meeting's own switch, or its series'.
  const companion = meetings
    .command('companion')
    .description('Whether the internal assistant stays in a meeting with you, listening only.');
  registerOperationCommand(companion, meetingsCompanionOperation, {
    name: 'set',
    arguments: [
      slug,
      id,
      { name: 'switch', field: 'companion', description: 'on, off, or on with private, voice or chat' },
    ],
    options: [{ flags: '--series', field: 'series', description: "for every meeting of this meeting's series" }],
  });
  registerOperationCommand(companion, meetingsCompanionStatusOperation, { name: 'status', arguments: [slug, id] });
  // The operator's private replies while it sits in (s18-operator-replies).
  registerOperationCommand(companion, meetingsCompanionReplyOperation, {
    name: 'reply',
    arguments: [
      slug,
      id,
      { name: 'reply', field: 'reply', description: 'stay_quiet, more, less, useful, not_useful, read or decline' },
    ],
  });
  registerOperationCommand(companion, meetingsCompanionReplyAskOperation, {
    name: 'ask',
    arguments: [slug, id, { name: 'topic', field: 'topic', description: 'what it should ask the room about' }],
  });
  registerOperationCommand(companion, meetingsCompanionReplySayOperation, {
    name: 'say',
    arguments: [slug, id, { name: 'line', field: 'line', description: 'one line, said word for word' }],
  });
  registerOperationCommand(companion, meetingsCompanionRoomLineApproveOperation, {
    name: 'approve',
    arguments: [slug, id, { name: 'line', field: 'line_id', description: 'the waiting room line, e.g. r1' }],
  });
  // Where its private notes go (s18-private-notes): one verified Slack DM, or the live view only.
  const noteSlack = companion
    .command('slack')
    .description("Send the internal assistant's private notes to a verified Slack direct message.");
  registerOperationCommand(noteSlack, meetingsCompanionSlackSetOperation, {
    name: 'set',
    arguments: [slug, { name: 'destination', field: 'destination', description: 'a Slack user id (U…) or DM id (D…)' }],
  });
  registerOperationCommand(noteSlack, meetingsCompanionSlackVerifyOperation, { name: 'verify', arguments: [slug] });
  registerOperationCommand(noteSlack, meetingsCompanionSlackStatusOperation, { name: 'status', arguments: [slug] });
  registerOperationCommand(noteSlack, meetingsCompanionSlackClearOperation, { name: 'clear', arguments: [slug] });
  const intro = meetings.command('intro').description('Answer an intro waiting in a networking meeting.');
  registerOperationCommand(intro, meetingsIntroApproveOperation, { name: 'approve', arguments: [slug, id] });
  registerOperationCommand(intro, meetingsIntroDeclineOperation, { name: 'decline', arguments: [slug, id] });
  const joiners = meetings.command('joiners').description('Add and remove ways to join meetings by their link.');
  registerOperationCommand(joiners, meetingsJoinersAddOperation, {
    name: 'add',
    arguments: [slug, adapter],
    options: [
      {
        flags: '--settings <file>',
        field: 'settings',
        description: "a JSON file with the adapter's settings (never its secrets; those are asked for here)",
        read: 'json-file',
      },
    ],
  });
  registerOperationCommand(joiners, meetingsJoinersRemoveOperation, { name: 'remove', arguments: [slug, adapter] });

  registerOperationCommand(joiners, joinerStatus, { name: 'status', arguments: [slug] });
  registerOperationCommand(joiners, joinerSignIn, { name: 'sign_in', arguments: [slug] });
  const chat = meetings.command('chat').description('Import a saved meeting chat, and read the chat of a meeting.');
  registerOperationCommand(chat, meetingsChatImportOperation, {
    name: 'import',
    arguments: [
      slug,
      {
        name: 'file',
        field: 'chat',
        description: 'the saved or copied chat, as a text file; - reads what is piped in',
        read: 'text-file',
        maxBytes: CHAT_FILE_MAX_BYTES,
      },
    ],
    options: [
      {
        flags: '--meeting <id>',
        field: 'meeting',
        description: 'the meeting it belongs to, from cardea meetings list',
      },
      { flags: '--title <title>', field: 'title', description: 'a new meeting for it: its title' },
      {
        flags: '--date <day>',
        field: 'date',
        description: 'a new meeting for it: its day, 2026-12-16, or with its start, 2026-12-16T18:30',
      },
      { flags: '--format <format>', field: 'format', description: 'auto (the default), meet, zoom or teams' },
      {
        flags: '--time-zone <zone>',
        field: 'time_zone',
        description: "the zone of the chat's clock times, such as Europe/Berlin; booking.time_zone or this machine's",
      },
      {
        flags: '--dry-run',
        field: 'dry_run',
        description: 'read the chat and say what would be stored; store nothing',
      },
    ],
  });
  registerOperationCommand(chat, meetingsChatLiveOperation, {
    name: 'live',
    arguments: [slug, id],
    options: [
      {
        flags: '--panel <file>',
        field: 'panel',
        description: 'JSON file containing the room code and observed messages',
        read: 'json-file',
      },
    ],
  });
  registerOperationCommand(chat, meetingsChatListOperation, {
    name: 'list',
    arguments: [slug, id],
    options: [
      { flags: '--limit <n>', field: 'limit', description: 'at most this many messages (default 500)', parse: Number },
      { flags: '--after <seq>', field: 'after', description: 'start after this message number', parse: Number },
    ],
  });
  registerOperationCommand(meetings, meetingsStartOperation, {
    name: 'start',
    arguments: [slug],
    options: [{ flags: '--title <title>', field: 'title', description: 'what to call it, for yourself' }],
  });
  const capture = meetings
    .command('capture')
    .description('Hear a meeting from this machine, with no bot in it (Linux, PipeWire or PulseAudio).');
  registerOperationCommand(capture, meetingsCaptureStartOperation, {
    name: 'start',
    arguments: [slug, id],
    options: [
      {
        flags: '--notice <how>',
        field: 'notice',
        description: 'how you told everyone in the meeting: chat (posted from your own account) or aloud',
      },
      {
        flags: '--tracks <which>',
        field: 'tracks',
        description: 'room_and_mic (default), or mic for your own voice notes with no room audio',
      },
      { flags: '--source <source>', field: 'source', description: 'auto (default), pipewire or pulse' },
      {
        flags: '--no-sound',
        field: 'sound',
        description: 'keep no sound of this one, also when meetings.record_audio is on',
      },
    ],
  });
  registerOperationCommand(capture, meetingsCaptureStopOperation, {
    name: 'stop',
    arguments: [slug, id],
    options: [
      {
        flags: '--reason <reason>',
        field: 'reason',
        description: 'done (default), objection, or removed: after either, room audio is never captured again',
      },
    ],
  });
  registerOperationCommand(capture, meetingsCaptureStatusOperation, {
    name: 'status',
    arguments: [slug, id],
    options: [
      { flags: '--limit <n>', field: 'limit', description: 'show this many segments (default 20)', parse: Number },
    ],
  });
  const fallback = meetings
    .command('fallback')
    .description('The offer of local capture once the notetaker is out of a meeting.');
  registerOperationCommand(fallback, meetingsFallbackReportOperation, {
    name: 'report',
    arguments: [slug, id],
    options: [
      {
        flags: '--what <what>',
        field: 'what',
        description: 'removed (default; an objection, so no room audio) or not_invited',
      },
    ],
  });
  registerOperationCommand(fallback, meetingsFallbackDismissOperation, { name: 'dismiss', arguments: [slug, id] });
  registerOperationCommand(fallback, meetingsFallbackStatusOperation, { name: 'status', arguments: [slug, id] });
  const transcript = meetings
    .command('transcript')
    .description('The transcript a meeting service made itself, for what a receptionist did not hear.');
  registerOperationCommand(transcript, meetingsTranscriptStatusOperation, { name: 'status', arguments: [slug, id] });
  registerOperationCommand(transcript, meetingsTranscriptFetchOperation, { name: 'fetch', arguments: [slug, id] });
  registerOperationCommand(transcript, meetingsTranscriptAutoOperation, {
    name: 'auto',
    arguments: [slug, id, { name: 'state', field: 'state', description: 'on or off; asks a person at this terminal' }],
  });
  const panel = meetings.command('panel').description("Cardea in Google Meet's side panel.");
  registerOperationCommand(panel, meetingsPanelShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(panel, meetingsPanelSetOperation, {
    name: 'set',
    arguments: [{ name: 'project-number', field: 'project_number', description: 'the number of your Google project' }],
  });
  registerOperationCommand(panel, meetingsPanelWithdrawOperation, {
    name: 'withdraw',
    arguments: [slug, { name: 'pass', field: 'pass', description: 'the id of the pass, from panel show' }],
  });
  const contacts = meetings.command('contacts').description('Extract and review held meeting contacts.');
  const contact = { name: 'contact', field: 'contact', description: 'contact row id' } as const;
  registerOperationCommand(contacts, extract, { name: 'extract', arguments: [slug, id] });
  registerOperationCommand(contacts, list, {
    name: 'list',
    arguments: [slug, id],
    options: [{ flags: '--offset <n>', field: 'offset', description: 'skip this many rows', parse: Number }],
  });
  registerOperationCommand(contacts, approve, { name: 'approve', arguments: [slug, id, contact] });
  registerOperationCommand(contacts, reject, { name: 'reject', arguments: [slug, id, contact] });
  registerOperationCommand(contacts, editContact, {
    name: 'edit',
    arguments: [slug, id, contact, { name: 'field', field: 'field', description: 'field to correct' }],
    options: [{ flags: '--from <file>', field: 'value', description: 'file holding the corrected text', read: 'text' }],
  });
  // The assistant one meeting's invitation names (PANT-3337).
  registerOperationCommand(meetings, meetingsAssistantOperation, {
    name: 'assistant',
    arguments: [slug, id],
    options: [
      { flags: '--assistant <assistant>', field: 'assistant', description: 'an assistant the role allows' },
      { flags: '--clear', field: 'clear', description: "back to the role's default assistant" },
    ],
  });
  // What it found out about a guest, in this one meeting (PANT-3342).
  registerOperationCommand(meetings, meetingsResearchOperation, {
    name: 'research',
    arguments: [slug, id],
    options: [
      { flags: '--in-calls <when>', field: 'in_calls', description: 'off, when_hosting or always' },
      { flags: '--depth <depth>', field: 'depth', description: 'basic or deep' },
      {
        flags: '--drive <yes|no>',
        field: 'drive',
        description: 'yes: it may suggest work and steer to a next step; no: it only listens and answers',
        parse: (value: string) => (value === 'yes' ? true : value === 'no' ? false : value),
      },
      { flags: '--clear', field: 'clear', description: "back to the role's research settings" },
    ],
  });
  // The operator's own calendars (PANT-3758).
  const yours = meetings.command('yours').description('The meetings on your own calendars, and sending an assistant.');
  registerOperationCommand(yours, meetingsYoursCalendarsOperation, { name: 'calendars', arguments: [slug] });
  registerOperationCommand(yours, meetingsYoursChooseOperation, {
    name: 'choose',
    arguments: [slug],
    options: [
      {
        flags: '--show <ids>',
        field: 'show',
        description: 'the calendars to show, by id with commas between them, or none',
        parse: calendarIds,
      },
      {
        flags: '--busy <ids>',
        field: 'busy',
        description: 'the calendars that count as busy when times are offered, or none; left out, they stay',
        parse: calendarIds,
      },
    ],
  });
  registerOperationCommand(yours, meetingsYoursListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(yours, meetingsYoursSendOperation, {
    name: 'send',
    arguments: [slug, { name: 'id', field: 'id', description: 'the id from cardea meetings yours list' }],
    options: [
      {
        flags: '--instead',
        field: 'instead',
        description: 'take notes there, and not in another of your meetings at the same time',
      },
      {
        flags: '--operator-there <yes|no>',
        field: 'operator_there',
        description: 'whether you are in that meeting yourself; then it leaves the talking to you',
      },
    ],
  });
  registerOperationCommand(yours, meetingsYoursNotesOperation, {
    name: 'notes',
    arguments: [slug],
    options: [
      {
        flags: '--calendars <ids>',
        field: 'calendars',
        description: 'the calendars whose meetings it takes notes in, by id with commas between them, or none',
        parse: calendarIds,
      },
      {
        flags: '--per-day <n>',
        field: 'per_day',
        description: 'the most meetings it joins a day; left out, it stays',
        parse: Number,
      },
    ],
  });
  registerOperationCommand(yours, meetingsYoursUnsendOperation, { name: 'unsend', arguments: [slug, id] });
  const followup = meetings
    .command('followup')
    .description('Build and read the ranked follow-up packet of a meeting. Cardea never sends the drafts.');
  registerOperationCommand(followup, followUpBuild, { name: 'build', arguments: [slug, id] });
  registerOperationCommand(followup, followUpShow, { name: 'show', arguments: [slug, id] });
}
