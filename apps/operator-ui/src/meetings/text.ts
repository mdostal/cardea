// Words for meetings, from trusted codes only: states, reasons, platforms and ways in. A title, an
// organiser or anything else an invitation says never passes through here; it goes through
// `UntrustedText`. `test/contract/meetings.test.ts` checks that every code of the server has its words.
import { OperationError } from '../api/client';
import type { MeetingRow } from '../api/operations';
import { words } from '../live/text';

export const STATES: Record<string, string> = {
  held: 'Waiting for you',
  scheduled: 'Will be joined',
  joining: 'Joining',
  in_meeting: 'In the meeting',
  ended: 'Over',
  missed: 'Missed',
  cancelled: 'Cancelled',
  skipped: 'Not joined',
  declined: 'Declined',
  failed: 'Did not work',
  // Told by events only, never stored.
  waiting: 'Waiting to be let in',
  operator_asked: 'Asking you to come',
  changing_room: 'Moving to another room',
  in_room: 'In a room of the meeting',
  rejoining: 'Connection dropped: joining again',
  left: 'Left the meeting',
  // Told by events only, and shown as a banner over the state, never in its place (PANT-2804).
  hearing_lost: 'Cannot hear the meeting',
  hearing_restored: 'Can hear the meeting again',
  camera_lost: 'The others cannot see its picture',
  camera_restored: 'The others can see its picture again',
  // It hosts and no person has come yet, or the first one came (PANT-4933): a banner too.
  waiting_for_guest: 'Waiting for the guest',
  guest_arrived: 'The guest came',
  // The internal assistant staying in with you (s18-sit-in); stopping is a banner over the state.
  sitting_in: 'Your assistant is sitting in, listening only',
  listening_stopped: 'Your assistant stopped listening',
};

export const REASONS: Record<string, string> = {
  // why it is joined, held or kept out of
  trusted_organiser: 'the organiser is on your list',
  unknown_organiser: 'the organiser is not on your list',
  auto_join_off: 'joining by itself is turned off',
  no_way_in: 'it has no link or number that this receptionist can use',
  number_not_allowed: 'this receptionist may not call its number',
  dial_in_off:
    'calling meetings is not allowed to this receptionist yet; Settings, under Meetings, says how to allow it',
  daily_cap: 'the day already has as many meetings as it may join',
  busy: 'another meeting is at the same time',
  too_late: 'it had started too long ago',
  cancelled: 'the organiser cancelled it',
  // why it did not get in
  not_admitted: 'somebody did not let it in',
  waited_out: 'nobody let it in',
  already_there: 'something else of yours was already in it',
  kept_out: 'somebody said no to another entry for the same meeting',
  not_checked: 'Cardea could not check whether something else of yours was in it',
  locked: 'the meeting was locked',
  sign_in_required: 'the meeting asks for a sign-in',
  unreachable: 'the meeting could not be reached',
  bad_target: 'the link or the number does not work',
  provider_error: 'the joining service failed',
  chrome_missing: 'no Google Chrome was found',
  no_display: 'Chrome has no separate display to draw on',
  profile_in_use: "the receptionist's Chrome profile is open in another window",
  no_voice: 'the receptionist has no voice set',
  no_line_free: 'the phone account had no call left for it, or it would have left none for a caller',
  // why it left
  outcome: 'the conversation was finished',
  scheduled_end: 'its time was over',
  max_minutes: 'it stayed as long as it may',
  silent: 'nothing was said for too long',
  no_show: 'the guest did not come',
  asked_to_leave: 'somebody asked it to leave',
  asked_to_end: 'it was asked to end the meeting for everybody',
  operator: 'you had it leave',
  handed_over: 'you took over in the meeting',
  drain: 'Cardea was stopping',
  removed: 'somebody removed it',
  ended: 'the meeting ended',
  lost: 'the connection was lost',
  room_failed: 'it was sent to another room and did not get there',
  // why it cannot hear the meeting
  captions_off: 'the captions are off, so nothing anybody says reaches it',
  speech_not_captioned: 'somebody is speaking but none of their words reach it',
  // why it waits although it would be joined
  your_meeting: 'you organised or accepted it, and notes are taken in your meetings',
  not_ready: 'the receptionist is not ready for it, and you chose that it waits',
  // why the internal assistant stopped listening, or could not sit in
  stop_recording: 'somebody asked it to stop recording',
  no_inside_role: 'this install has no internal role to sit in, so it left',
  way_in_cannot_sit_in: 'this way into the meeting cannot keep it in the meeting, so it left',
  // a meeting made to hold a chat the operator imported
  imported: 'its chat was imported',
  // a meeting the operator started on this computer
  started_here: 'you started it on this computer',
};

/** The reasons that read differently in one state. */
const IN_STATE: Record<string, string> = {
  'scheduled operator': 'you let it in',
  'declined operator': 'you said no',
  'cancelled operator': 'you took it back',
  'ended cancelled': 'stopped before it was in',
  'left cancelled': 'stopped before it was in',
};

/**
 * The one-line fix for a join failure whose cause Cardea knows; `<slug>` stands for the receptionist.
 * The same causes as the server's JOIN_FIXES (src/meetings/join-fixes.ts), held together by a contract test. The
 * server's words are the terminal's; these name the page (PANT-3649), and what only a terminal does is in FIX_COMMANDS.
 */
export const FIXES: Record<string, string> = {
  chrome_missing:
    'Put google-chrome-stable on the PATH of the shell that starts Cardea on the computer it runs on, then restart it.',
  no_display: 'Set display to auto and install Xvfb or gamescope on the computer that runs Cardea.',
  profile_in_use: "Close the other Chrome window open on the receptionist's profile, then try again.",
  no_voice: 'Choose a voice for the receptionist: open Settings, then How it runs.',
  already_there:
    'Only one of yours is ever in a meeting. End the recording of it on this computer, or take the other receptionist or the other Cardea out, to let this one in.',
  kept_out:
    'Somebody said no to another entry for this meeting, so nothing goes in by itself. If they agree now, send the receptionist there by hand.',
  not_admitted:
    'Only the organiser can let it in. It goes under its own name and does not try again. Ask them to let it in, then send the receptionist there by hand.',
  waited_out:
    'Only the organiser can let it in, and nobody did in time. Ask them to look for it at the door, then send the receptionist there by hand.',
  locked: 'The organiser has to unlock the meeting. Then send the receptionist there by hand.',
  not_checked: 'Send the receptionist to this meeting by hand. If that fails too, restart Cardea.',
  no_line_free:
    'Send the receptionist to this meeting again and allow it the last call, or raise how many calls the phone account may hold.',
};

/** The kept terminal command after a fix, shown under a closed "At a terminal" line (PANT-3649). */
export const FIX_COMMANDS: Record<string, string> = {
  chrome_missing: 'cardea setup chrome',
  no_display: 'cardea doctor',
};

/** How to fix why a meeting failed, or empty when Cardea does not know. */
export const fixText = (reason: string | null | undefined, slug: string): string =>
  reason && Object.hasOwn(FIXES, reason) ? (FIXES[reason] ?? '').replace('<slug>', slug) : '';

/** The terminal command that goes with a fix, or empty. */
export const fixCommand = (reason: string | null | undefined): string =>
  reason && Object.hasOwn(FIX_COMMANDS, reason) ? (FIX_COMMANDS[reason] ?? '') : '';

/**
 * Where on the pages each missing piece of a receptionist is added (PANT-3649). The server's `fix` is the
 * terminal's; it is shown under a closed "At a terminal" line only for a piece no page adds yet, or adds on purpose
 * at a terminal only (`READY_AT_A_TERMINAL`). The keys are the server's READY_PIECES, held by a contract test.
 */
export const READY_PLACES: Record<string, string> = {
  name: 'Give it a name on the Settings page.',
  purpose: 'No page says yet what it is there for.',
  opening_line: 'Write its opening line under First words on its page in Assistants.',
  public_entries: 'Add public entries on the Knowledge page.',
  answering: 'Turn Answering on in Settings.',
  book_or_message:
    'In Settings, open Your rules and have it take a message when it cannot answer, or let it hold times in meetings.',
  way_to_end: 'No page adds a way into meetings, on purpose.',
};

/** The pieces whose terminal command stays on the page, closed. */
export const READY_AT_A_TERMINAL: ReadonlySet<string> = new Set([
  'purpose',
  'public_entries',
  'book_or_message',
  'way_to_end',
]);

export const stateText = (state: string): string => words(state, STATES);

/** Why a meeting is in its state, or empty when nothing says so. */
export const reasonText = (state: string, reason: string | null | undefined): string =>
  reason ? (IN_STATE[`${state} ${reason}`] ?? words(reason, REASONS)) : '';

export const PLATFORMS: Record<string, string> = {
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  unknown: 'Platform not known',
};

export const platformText = (platform: string): string => words(platform, PLATFORMS);

export const WAYS: Record<string, string> = {
  link: 'by link',
  dial_in: 'by dialling in',
  both: 'by link or by dialling in',
  none: 'no way in',
};

const BROWSER_JOINER = 'channel.meet-browser';
export const hasBrowserJoiner = (value: string) => value.split(', ').includes(BROWSER_JOINER);

/** The kinds of joiner, by the adapter that is one. An adapter that is not listed is shown by its id. */
const JOINERS: Record<string, string> = {
  'channel.phone-twilio': 'dial-in',
  'channel.phone-plivo': 'dial-in',
  [BROWSER_JOINER]: 'browser',
  'channel.meet-hosted': 'hosted bot',
};

/** Why the transcript of a meeting joined by phone names nobody (PANT-4256). */
export const NOBODY_NAMED =
  'Joined by phone: everybody is heard over one line, so nobody can be told apart and no names are shown.';
export const byPhone = (joiner: string | null): boolean => joiner !== null && JOINERS[joiner] === 'dial-in';

export const joinerText = (id: string): string => JOINERS[id] ?? id;

/** "by link", and once a joiner was tried, through which: "by link (browser)". */
export function wayText({ way_in, joiner }: Pick<MeetingRow, 'way_in' | 'joiner'>): string {
  const way = words(way_in, WAYS);
  return joiner ? `${way} (${joinerText(joiner)})` : way;
}

const MINUTE = 60_000;

/** "12 min", "3 h 5 min", "2 days". */
export function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}

/** How long a held meeting still waits: nobody is asked again once it starts. */
export function timeLeft(startsAt: string, now: number): string {
  const left = Date.parse(startsAt) - now;
  if (Number.isNaN(left)) return '';
  return left > 0 ? `${span(left)} left to decide; at its start it counts as missed` : 'It is starting now';
}

/** A missed meeting that is still going on can be joined by hand. */
export const stillRunning = (meeting: MeetingRow, now: number): boolean =>
  meeting.state === 'missed' && Date.parse(meeting.ends_at) > now;

export const NOT_A_WAY_IN =
  'There is no meeting link in that, and no number with its digits. Links of Zoom, Google Meet, Microsoft Teams and Webex are understood; write a number with + and its country code, then the digits, as in +14155550100,,0000000000#.';

/**
 * What a refused meeting action says. The server's own sentence is fixed text that holds no link, no
 * number and nothing from an invitation. An input that was not understood has no sentence: `invalid`.
 */
export function refusal(
  error: unknown,
  unclear = 'That did not work. Nothing was changed; try again.',
  invalid = unclear,
): string {
  if (!(error instanceof OperationError)) return unclear;
  switch (error.code) {
    case 'invalid_input':
      return /^[A-Z].*[.]$/s.test(error.message) ? error.message : invalid;
    case 'forbidden':
      return 'This device is not allowed to do that.';
    case 'rate_limited':
      return 'Too many requests from this device. Wait a moment and try again.';
    case 'too_large':
      return error.message || 'The company did not take all of this. It may be too large.';
    case 'network':
      return 'Cardea did not answer. Nothing is known to have changed; look again when it is back.';
    default:
      return unclear;
  }
}
