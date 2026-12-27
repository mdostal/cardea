// The three questions a hosted voice agent may ask during a call (s28-phone-agent). Each answer is text the agent
// reads or uses; it never carries anything private: free times are start and end only, a time request is held for
// the operator, and a message is kept until the call ends. Every argument is untrusted text, capped and checked.
// "Is this person known" is never answered.
import type { ContactRef } from '@cardea/conversation';
import type { PhoneAgentQuestion } from '../contracts/phone-agent.js';
import type { HostedCalls } from '../core/receptionist-runtime.js';
import { stripControl } from '../screening/config.js';

/** The most free times one answer lists. */
export const FREE_TIMES_MAX = 6;

/** The message fields a call collected, kept until it ends. */
export interface HeldMessage {
  callerName?: string;
  callbackNumber?: string;
  reason?: string;
  note?: string;
}

/** One argument as a short line of text, or `undefined`. */
export function argText(args: Readonly<Record<string, unknown>>, name: string, max: number): string | undefined {
  const value = args[name];
  if (typeof value !== 'string') return undefined;
  const text = stripControl(value.replace(/\s+/g, ' ')).slice(0, max);
  return text === '' ? undefined : text;
}

/** A start the agent gave back: an ISO date and time, nothing else. */
const isTime = (text: string): boolean => /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(text);

export interface QuestionContext {
  readonly hosted: HostedCalls;
  readonly contact: ContactRef;
  readonly signal: AbortSignal;
  /** Keeps a message for the ended call. */
  holdMessage(fields: HeldMessage): void;
}

/** The answer to one question, as text for the agent. Never throws. */
export async function answerQuestion(
  question: PhoneAgentQuestion,
  args: Readonly<Record<string, unknown>>,
  ctx: QuestionContext,
): Promise<string> {
  try {
    switch (question) {
      case 'free_times': {
        const times = await ctx.hosted.freeTimes(ctx.signal, FREE_TIMES_MAX);
        if (times.length === 0) return 'No open times can be offered now. Offer to take a message instead.';
        return JSON.stringify({
          times: times.map((t) => (t.end === undefined ? { start: t.start } : { start: t.start, end: t.end })),
        });
      }
      case 'ask_for_time': {
        const start = argText(args, 'start', 40);
        if (start === undefined || !isTime(start)) {
          return 'That is not one of the open times. Call free_times and use a start exactly as it returned it.';
        }
        const name = argText(args, 'name', 120);
        const note = argText(args, 'note', 300);
        const held = await ctx.hosted.askForTime(
          ctx.contact,
          { start, ...(name === undefined ? {} : { name }), ...(note === undefined ? {} : { note }) },
          ctx.signal,
        );
        if (held.held) {
          return 'The time is asked for and held for the operator to confirm. Tell the caller they will hear back; it is not booked yet.';
        }
        return held.why === 'booking_off'
          ? 'Times cannot be asked for on this line. Offer to take a message instead.'
          : 'That time is no longer open. Call free_times again, or offer to take a message.';
      }
      case 'take_message': {
        const fields: HeldMessage = {};
        const callerName = argText(args, 'name', 120);
        const callbackNumber = argText(args, 'callback', 40);
        const reason = argText(args, 'reason', 500);
        const note = argText(args, 'note', 1000);
        if (callerName !== undefined) fields.callerName = callerName;
        if (callbackNumber !== undefined) fields.callbackNumber = callbackNumber;
        if (reason !== undefined) fields.reason = reason;
        if (note !== undefined) fields.note = note;
        ctx.holdMessage(fields);
        return 'The message is taken and will be passed on.';
      }
    }
  } catch {
    return 'That cannot be done right now. Offer to take a message instead.';
  }
}
