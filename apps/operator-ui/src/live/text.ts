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
  forward_failed: 'forward failed',
  operator_unavailable: 'operator unavailable',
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
      return line.code === 'stopped' ? 'recording stopped, lines from here are not stored' : 'recording on';
    case 'takeover':
      return line.code === 'take' ? 'operator took over' : 'operator handed back to Cardea';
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

/** The short form of a session id for the header and the switcher. */
export function shortId(id: string): string {
  return id.length > 10 ? `…${id.slice(-8)}` : id;
}
