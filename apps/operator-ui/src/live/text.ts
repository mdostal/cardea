// Words for the live panel. Every phrase here is built from trusted codes only (actions, reasons,
// verdicts, target ids); an unknown code becomes readable words when it is a plain snake_case code
// and "other" when it is anything else, so nothing from outside can arrive through this file.
import type { EventLine, Outcome } from './reduce';

// Keyed by the server's enums (`apps/receptionist/src/events/types.ts`); `contract.test.ts` checks the keys.
export const ACTIONS: Record<string, string> = {
  forward: 'put through',
  take_message: 'take a message',
  end: 'end the call',
};

export const REASONS: Record<string, string> = {
  // decisions and endings
  completed: 'completed',
  caller_request: 'caller asked',
  no_fit: 'no fit',
  guard: 'monitor stepped in',
  limit: 'limit reached',
  model_failure: 'model failed',
  caller_ended: 'caller ended',
  caller_hung_up: 'caller hung up',
  our_failure: 'something of ours broke',
  pitch_kept: 'pitch kept and closed',
  missed: 'missed',
  forward_failed: 'forward failed',
  operator_unavailable: 'operator unavailable',
  carrier_failed: 'the carrier did not record',
  carrier_unconfirmed: 'the carrier did not confirm',
  carrier_confirmed: 'the carrier confirmed',
  carrier_never_confirmed: 'the carrier never confirmed',
  limit_reached: 'limit reached',
  caller_chose: 'caller chose',
  operator: 'operator',
  operator_ended: 'you ended the call',
  // monitor reasons
  limit_turns: 'too many turns',
  limit_duration: 'call too long',
  limit_repeat: 'repeating itself',
  limit_output: 'reply too long',
  limit_silence: 'silence',
  limit_tokens: 'token limit',
  limit_tool_calls: 'tool call limit',
  limit_dtmf: 'keypad limit',
  limit_cost: 'cost limit',
  policy_violation: 'policy violation',
  extraction_attempt: 'extraction attempt',
  override_attempt: 'override attempt',
  loop_detected: 'loop detected',
  operator_kill: 'operator ended it',
};

export const VERDICTS: Record<string, string> = {
  refuse: 'monitor refused a reply',
  end: 'monitor ended the call',
  handoff: 'monitor handed off',
  restart: 'monitor restarted the conversation',
};

/** A trusted code as words: a known phrase, readable snake_case, or "other". */
export function words(code: string | undefined, known: Record<string, string> = REASONS): string {
  if (!code) return '';
  const phrase = known[code];
  if (phrase) return phrase;
  return /^[a-z][a-z_]{0,40}$/.test(code) ? code.replaceAll('_', ' ') : 'other';
}

/**
 * The label for a forward target. Targets are named by id (e.g. `front-desk`); an id that looks like
 * a number is never shown.
 */
export function targetLabel(id: string | undefined): string {
  if (!id) return 'the forward target';
  if ((id.match(/\d/g)?.length ?? 0) >= 5 || !/^[A-Za-z0-9][\w .-]{0,40}$/.test(id)) return 'the forward target';
  return id.replaceAll('_', ' ');
}

export function eventLineText(line: EventLine): string {
  switch (line.event) {
    case 'decision': {
      const action =
        line.code === 'forward' ? `put through to ${targetLabel(line.targetId)}` : words(line.code, ACTIONS);
      return line.reason ? `decided: ${action} (${words(line.reason)})` : `decided: ${action}`;
    }
    case 'verdict':
      return line.reason ? `${words(line.code, VERDICTS)} (${words(line.reason)})` : words(line.code, VERDICTS);
    case 'forward': {
      const how = line.by === 'operator' ? ' (by the operator)' : line.by === 'warm' ? ' (warm)' : '';
      return `putting through to ${targetLabel(line.targetId)}${how}`;
    }
    case 'forward_result': {
      const target = targetLabel(line.targetId);
      if (line.code === 'reached') return `${target} answered`;
      if (line.code === 'not_reached') return `${target} did not answer`;
      if (line.code === 'failed') return `could not put through to ${target}`;
      return `put through to ${target}, result unknown`;
    }
    case 'recording':
      if (line.code === 'stopped') return 'recording stopped, lines from here are not stored';
      if (line.code === 'carrier_unconfirmed') return 'the carrier has not confirmed that the recording stopped';
      if (line.code === 'caller_final') return 'the caller asked not to be recorded';
      if (line.code === 'carrier_confirmed') return 'the carrier confirmed that the recording stopped';
      if (line.code === 'carrier_never_confirmed')
        return 'the carrier never confirmed that the audio recording stopped';
      return line.code === 'transcript_only' ? 'the carrier did not start the recording' : 'recording on';
    case 'takeover':
      if (line.code === 'take') return 'operator took over';
      return line.reason === 'idle'
        ? 'handed back to Cardea after two minutes without a line'
        : 'operator handed back to Cardea';
    case 'memory':
      return line.reason === 'late'
        ? 'answered without earlier conversations: the search took too long'
        : 'answered without earlier conversations: the search failed';
    case 'thought': {
      const id = /^t[0-9]{1,3}$/.test(line.targetId ?? '') ? `thought ${line.targetId}` : 'a thought';
      if (line.code === 'asked' && line.preparing) return `getting ready in the background… (${id})`;
      if (line.code === 'set_aside') return `${id} set aside: the call turned to something else`;
      if (line.code === 'asked') return `thinking in the background… (${id})`;
      if (line.code === 'added') return `${id}: the caller added a detail, thinking again`;
      if (line.code === 'answered') return line.reason === 'found' ? `${id} is ready` : `${id}: nothing found`;
      if (line.code === 'failed') return line.reason === 'timeout' ? `${id} ran out of time` : `${id} failed`;
      if (line.code === 'told') return `${id} brought into the conversation`;
      if (line.code === 'dropped') return `${id} dropped: the caller made it moot`;
      return `${id} not brought in: left for you as a follow-up`;
    }
    case 'elevation':
      if (line.code === 'elevated') {
        return line.reason === 'internal_call' ? 'elevated: internal call' : 'elevated: passphrase accepted';
      }
      if (line.code === 'relocked') return 're-locked: outside party present';
      if (line.code === 'locked_out') return 'passphrase locked out after too many failed attempts';
      if (line.code === 'refused') return 'elevation refused: outside party present';
      return 'passphrase attempt failed';
  }
}

/** The outcome card's headline and its second line. */
export function outcomeText(outcome: Outcome): { title: string; detail: string } {
  switch (outcome.outcome) {
    case 'forwarded': {
      const target = targetLabel(outcome.targetId);
      const reached = outcome.reached === 'no' ? 'not reached' : outcome.reached === 'yes' ? 'reached' : '';
      return { title: 'Forwarded', detail: reached ? `To ${target}, ${reached}.` : `To ${target}.` };
    }
    case 'message_taken':
      return { title: 'Message taken', detail: outcome.why ? `Why: ${words(outcome.why)}.` : '' };
    default:
      return { title: 'Ended', detail: outcome.why ? `Why: ${words(outcome.why)}.` : '' };
  }
}

/** `mm:ss`, or `h:mm:ss` from an hour. Negative or unknown durations read 00:00. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** Where a conversation runs: the phone, or which text channel. */
/** Known channel adapters by id, as a person would name them (PANT-3419); the id itself sits under Technical details. */
export const CHANNEL_NAMES: Record<string, string> = {
  'channel.local': 'Test talk',
  'channel.gmail': 'Email',
  'channel.imap': 'Email',
  'channel.linkedin': 'LinkedIn',
  'channel.slack': 'Slack',
  'channel.telegram': 'Telegram',
  'channel.linkedin-paste': 'LinkedIn',
  'channel.dm-bridge': 'Direct message',
  'channel.note': 'Note',
  // A call a phone agent at another company answered and Cardea kept afterwards (PANT-3646).
  'phone_agent.retell': 'Answered at Retell',
};

/** The plain name of a channel id, or null when it is not a known one ("channel.imap:work" reads as "Email"). */
export function knownChannel(id: string): string | null {
  return CHANNEL_NAMES[id] ?? CHANNEL_NAMES[id.split(':')[0] ?? ''] ?? null;
}

/** Where a live conversation runs, in plain words: "Phone call", "Test talk", "Slack". */
export function channelText(channel: { id: string; kind: string }): string {
  if (channel.kind === 'live') return knownChannel(channel.id) ?? 'Phone call';
  return knownChannel(channel.id) ?? 'Text conversation';
}

/** The short form of a session id for the header and the switcher. */
export function shortId(id: string): string {
  return id.length > 10 ? `…${id.slice(-8)}` : id;
}

/**
 * What a refused control says, by the server's code (`TAKEOVER_REFUSALS`); `takeover-ops.test.ts`
 * checks that every code has its words.
 */
export const REFUSALS: Record<string, string> = {
  not_live: 'This call has ended or is already being put through. Nothing was done.',
  unsupported_by_runtime: 'Not available on this channel: its voice cannot speak a line of yours.',
  already_taken: 'Another device already has this conversation. Nothing was changed.',
  not_taken: 'Nobody has this conversation; Cardea is answering.',
  unknown_target: 'That forward target is no longer set up. Nothing was done.',
  no_target: 'No forward target is set up. Nothing was done.',
  message_only: 'Nobody took this call before; it is not put through again.',
  forward_in_meeting: 'A meeting is not put through. Join it yourself, then leave it handed over.',
  line_refused: 'The line was not spoken.',
};

/** Shown to the operator while a stop is not confirmed. */
export const UNCONFIRMED =
  'The carrier has not confirmed that the audio stopped. Cardea asks it again; end the call to be sure.';

/** What a refused recording control says, by the server's code (`RecordingStartRefusal`). */
export const RECORDING_REFUSALS: Record<string, string> = {
  not_live: 'This call has ended. Nothing was changed.',
  already_recording: 'This call is already being recorded.',
  stopped_by_caller: 'The caller asked not to be recorded, so it cannot be started again on this call.',
  unsupported_by_runtime: 'This channel cannot record audio.',
  stopped: 'Recording was stopped again before it had started.',
  carrier_unconfirmed: UNCONFIRMED,
  carrier_failed: 'The carrier did not start the recording. Nothing is recorded; try again.',
};

/** Why a line was refused, by a word of the server's fixed sentence; none of them repeats the line. */
const LINE_REFUSALS: readonly [RegExp, string][] = [
  [/\bempty\b/, 'The line is empty.'],
  [/\blonger than\b/, 'The line is too long; 500 characters at most.'],
  [/\bpassword\b/, 'The line looks like it holds a key, a token or a password, so it was not spoken.'],
  [/\bat most\b/, 'One line every two seconds at most. Try again in a moment.'],
];

/**
 * The fixed words for a control that failed. The server answers `invalid_input` with `<code>: <fixed
 * sentence>`; only the code decides what is shown, so nothing in an answer reaches the page as it is.
 */
export function refusalText(code: string, message: string, refusals = REFUSALS): string {
  const named = Object.hasOwn(refusals, code) ? code : (/^([a-z_]+):/.exec(message)?.[1] ?? code);
  if (named === 'line_refused') {
    return LINE_REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? (REFUSALS.line_refused as string);
  }
  if (Object.hasOwn(refusals, named)) return refusals[named] as string;
  if (code === 'forbidden') return 'This device is not allowed to steer calls.';
  if (code === 'rate_limited') return 'Too many requests from this device. Wait a moment and try again.';
  if (code === 'network') return 'The operator listener did not answer. The call goes on; try again.';
  return 'That did not work. The call goes on; try again.';
}

/** A configured target's label for a control, or the neutral words when it could be a number. */
export function forwardLabel(label: string | undefined): string {
  if (!label || (label.match(/\d/g)?.length ?? 0) >= 5) return 'the forward target';
  return label;
}

/** The warning on a held call close to its length limit (PANT-3304); the time left is shown beside it. */
export function lengthLeftText(ms: number): string {
  return ms > 0 ? 'The call-length limit ends this call soon.' : 'The call-length limit is ending this call.';
}
