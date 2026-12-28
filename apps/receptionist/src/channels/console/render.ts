// What the console prints (s1-console-channel). Every caller and model text is
// printed inert (control characters escaped), so nothing typed or generated
// can move the cursor or fake a line. A forward shows the target's label,
// never its number: the console holds no number to show.
import { inert } from '../../cli/output.js';
import type { CallOutcome, MessageRecord, OutcomeSink } from '../../contracts/index.js';

export function receptionistLine(text: string): string {
  return `receptionist: ${inert(text)}`;
}

/** A line the operator put into the conversation (ui-takeover-ops), told apart from the receptionist's own. */
export function operatorLine(text: string): string {
  return `[operator] ${inert(text)}`;
}

export function callerLine(text: string): string {
  return `caller: ${inert(text)}`;
}

/** The one-line outcome, then a taken message's stored fields, one per line. */
export function outcomeLines(
  outcome: CallOutcome,
  message: MessageRecord | undefined,
  labelOf: (targetId: string) => string | undefined,
  withhold: (text: string) => boolean = () => false,
): string[] {
  switch (outcome.kind) {
    case 'forwarded': {
      const label = inert(labelOf(outcome.targetId) ?? outcome.targetId);
      return [outcome.mode === 'simulated' ? `would forward to ${label}` : `forwarded to ${label}`];
    }
    case 'message_taken': {
      const lines = [`message taken (${outcome.why.replace(/_/g, ' ')})`];
      if (message) {
        const fields: [string, string | undefined][] = [
          ['name', message.callerName],
          ['callback', message.callbackNumber],
          ['reason', message.reason],
          ['note', message.note],
          ['summary', message.summary],
        ];
        for (const [key, value] of fields) {
          if (value !== undefined) lines.push(`  ${key}: ${withhold(value) ? '(withheld)' : inert(value)}`);
        }
      }
      return lines;
    }
    case 'ended':
      return [`ended (${outcome.why.replace(/_/g, ' ')})`];
  }
}

/**
 * The outcome sink of this story: it prints. A stored field that `withhold`
 * flags (rules text, a target's number, a secret) prints as `(withheld)`:
 * the model writes the message fields, so they are checked like its replies.
 */
export function printingOutcomeSink(
  write: (line: string) => void,
  labelOf: (targetId: string) => string | undefined,
  withhold?: (text: string) => boolean,
): OutcomeSink {
  return {
    async record({ outcome, message }) {
      for (const line of outcomeLines(outcome, message, labelOf, withhold)) write(line);
    },
  };
}
