// An ended hosted call, kept the way the receptionist keeps its own (s28-phone-agent). The provider's transcript
// becomes the call's history and stored turns, a message the agent took becomes the outcome, and `finishCall`
// writes the summary, message, memory, notes and outcome once. The caller is only `claimed`: a number a provider
// passed on is no proof of who rang. Every line of the transcript is untrusted text, kept as data.
import { createHash } from 'node:crypto';
import type { ContactRef, ConversationOutcome, HistoryMessage } from '@cardea/conversation';
import type { StoredTurn } from '../calls/records.js';
import type { StoredEnds } from '../contracts/caller-number.js';
import { deriveContactId } from '../contracts/contact.js';
import type { EndHow } from '../contracts/index.js';
import type { CallOutcome } from '../contracts/outcome.js';
import type { PhoneAgentCall } from '../contracts/phone-agent.js';
import type { HostedCalls } from '../core/receptionist-runtime.js';
import type { HeldMessage } from './questions.js';

/** The most lines and characters a stored transcript keeps. */
const MAX_LINES = 400;
const MAX_LINE_CHARS = 2_000;

const E164 = /^\+[1-9]\d{6,14}$/;

/** This install's id of a provider's call: stable, opaque and safe as an event and session id. */
export function hostedCallId(adapterId: string, providerCallId: string): string {
  return `pa_${createHash('sha256').update(`${adapterId}:${providerCallId}`).digest('hex').slice(0, 24)}`;
}

/** The caller, as the provider says: a phone contact, `claimed`; an unknown number is its own anonymous contact. */
export function hostedContact(salt: string, from: string | undefined, callId: string): ContactRef {
  const number = from !== undefined && E164.test(from) ? from : undefined;
  return {
    contactId: deriveContactId(salt, 'phone', number ?? `anonymous:${callId}`),
    assurance: 'claimed',
  };
}

const lineText = (text: string): string => text.slice(0, MAX_LINE_CHARS);

export interface EndedCall {
  readonly callId: string;
  readonly contact: ContactRef;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly turns: readonly StoredTurn[];
  readonly history: readonly HistoryMessage[];
  readonly message?: HeldMessage;
  readonly how: EndHow;
}

/** The provider's call, read into what finishing needs. `call` may be missing when it never came. */
export function endedCall(input: {
  callId: string;
  contact: ContactRef;
  call: PhoneAgentCall | undefined;
  message: HeldMessage | undefined;
  firstSeenMs: number;
  nowMs: number;
}): EndedCall {
  const { call } = input;
  const lines = (call?.transcript ?? []).filter((line) => line.text.trim() !== '').slice(0, MAX_LINES);
  const startMs = call?.startedAt ?? input.firstSeenMs;
  const endMs = Math.max(call?.endedAt ?? input.nowMs, startMs);
  const turns: StoredTurn[] = lines.map((line, idx) => ({
    idx,
    role: line.role === 'caller' ? 'party' : 'assistant',
    text: lineText(line.text),
  }));
  const history: HistoryMessage[] = turns.map((turn) => ({
    role: turn.role === 'party' ? 'party' : 'assistant',
    text: turn.text,
  }));
  const hungUp = call?.reason !== undefined && /hang ?up|hangup|caller/i.test(call.reason);
  const how: EndHow =
    turns.length === 0 && input.message === undefined
      ? { by: 'engine', nobodySpoke: true }
      : hungUp
        ? { by: 'caller_hung_up' }
        : { by: 'engine' };
  return {
    callId: input.callId,
    contact: input.contact,
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    turns,
    history,
    ...(input.message === undefined ? {} : { message: input.message }),
    how,
  };
}

/** Keeps the call once, through the receptionist's own finishing path. */
export async function finishEnded(
  hosted: HostedCalls,
  ended: EndedCall,
  facts: { rulesHash: string; modelId: string; ends?: StoredEnds },
): Promise<CallOutcome> {
  const outcome: ConversationOutcome =
    ended.message !== undefined
      ? { action: { type: 'take_message', message: { ...ended.message } }, cause: 'decision' }
      : {
          action: { type: 'end', reason: 'completed' },
          cause: ended.how.by === 'caller_hung_up' ? 'caller_ended' : 'decision',
        };
  return hosted.finish(
    {
      sessionId: ended.callId,
      contact: ended.contact,
      outcome: () => outcome,
      state: () => ({ history: ended.history }),
    },
    ended.how,
    {
      startedAt: ended.startedAt,
      endedAt: ended.endedAt,
      rulesHash: facts.rulesHash,
      modelId: facts.modelId,
      turns: ended.turns,
      messageOnly: true,
      ...(facts.ends === undefined ? {} : { ends: facts.ends }),
    },
  );
}
