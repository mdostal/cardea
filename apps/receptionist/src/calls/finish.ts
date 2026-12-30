// Finishing a call (s1-call-outcomes, D35): how the conversation ended, and
// what the channel saw, become exactly one `CallOutcome`. Then, once and
// after the call (never in the audio path): the summary, the message record
// when one was taken, the contact's memory, and one write to the outcome sink.
//
// Mapping:
// - engine `forward` with a forward result reached `yes` or `unknown` (a cold
//   transfer cannot know) is `forwarded`; one reached `no`, or no forward
//   result at all, is `message_taken` why `forward_failed` when the channel
//   then took a message, otherwise `ended`;
// - engine `take_message` is `message_taken` why `no_fit`, `limit_reached`
//   when a limit, the monitor or the guard caused it, `operator_unavailable`
//   when the model failed or the receptionist has no forward target (a
//   message-only receptionist takes every caller's message, fit or not, so the
//   message says nothing about fit: PANT-2675);
// - engine `end` is `ended`, why the guard reason when there is one;
// - a call that ended because something of ours broke is `ended` why `our_failure`, whatever the engine had
//   decided (PANT-4160);
// - no engine outcome: `ended` why `caller_hung_up` or `completed`;
// - a conversation in which nobody said a word (a meeting with only the bridge's prompts in it) is
//   `ended`, why the limit that ended it, and leaves no message;
// - a phone caller who was not put through leaves one record, whoever ended the call and why (PANT-4295): `leftBehind`
//   puts their own words beside the message, or writes one from them when none was taken. The call is then
//   `message_taken`. One that broke on our side, that the operator ended, that booked a time or that was a seller's
//   keeps its `ended` and has the message beside it, so there is one alert at most. A call without words has none;
// - an operator's end (ui-takeover-ops) is `ended` why `operator_ended`, whatever the engine had
//   decided; an operator's forward maps like the model's and says `by: operator`.
import {
  type ContactRef,
  type ConversationOutcome,
  type HistoryMessage,
  isFollowUp,
  type ThoughtRecord,
} from '@cardea/conversation';
import type { CallMemoryNote, CallOutcome, EndHow, HeardKind, MessageRecord, OutcomeSink } from '../contracts/index.js';
import { type HeardOut, hearOutIntake } from './hear-out-intake.js';
import type { MemoryCapability } from './memory-seam.js';
import { rememberCall } from './memory-writer.js';
import { buildMessageRecord, type MessageFields, withoutNoNumber } from './message.js';
import { type SummaryDeps, summarise, templateSummary, withFollowUps, withNote } from './summary.js';

export interface FinishDeps {
  summary: SummaryDeps;
  /** A channel may supply its own post-call record. Undefined uses the ordinary call summary. */
  recordSummary?(deps: SummaryDeps, endedAt: string): Promise<string | undefined>;
  sink: OutcomeSink;
  /** The receptionist's memory; when absent nothing is remembered. */
  memory?: MemoryCapability;
  /** Receptionist id, stamped on remembered records for `callers.shared_memory` filtering. */
  receptionistId?: string;
  newMessageId: () => string;
  /** ISO 8601 time. */
  now: () => string;
  /** No forward target is configured: a message is all the receptionist can take, so it is never `no_fit`. */
  messageOnly?: boolean;
  /** The message with what code knows of it: the number the caller said they call from (PANT-4152). */
  completeMessage?: (message: MessageFields) => MessageFields;
  /**
   * What a caller leaves the operator (PANT-4295): `message`, when one was taken, with their own words and the way back
   * beside it. Undefined when they said nothing, or an operator had them.
   */
  leftBehind?: (
    state: { readonly history: readonly HistoryMessage[]; readonly facts?: Readonly<Record<string, string>> },
    how: EndHow,
    message: MessageFields | undefined,
  ) => MessageFields | undefined;
  /**
   * The message with a way back, asked after the summary is written: the number of the line goes to no model (D157).
   * `lineNumber`: it is the one the call came from and not one they said, so it goes into no event either.
   */
  withWayBack?: (message: MessageFields) => { message: MessageFields; lineNumber: boolean };
  /** After an untaken put-through they chose or moved a time instead: that settled the call. */
  bookedAfter?: () => boolean;
  /** The record is kept without an alert: a seller, who was turned down or is filed. */
  noAlert?: () => boolean;
  /** Told when an operator takes the conversation, and when they let go of it: what was said until then reached them. */
  heldByOperator?: (held: boolean) => void;
  /**
   * What the record of a put-through nobody took starts with: who it was, what about, what they answered (PANT-4292).
   * Their words, so untrusted like the summary it goes into.
   */
  notTaken?: (history: readonly HistoryMessage[]) => string;
  /** Why the engine's own end ended the call, when a limit outside the model decided it (a seller kept: `pitch_kept`). */
  endedWhy?: () => 'pitch_kept' | undefined;
  /**
   * A seller or a would-be partner was heard out (PANT-3540): once the call is written, what they left is read
   * from the transcript and filed. A failure here is the filer's to report; it never touches the call's record.
   */
  heardOut?: {
    kind(): HeardKind | undefined;
    file(heard: HeardOut, call: { sessionId: string; contactId: string; endedAt: string }): Promise<void>;
  };
}

/** What `finishCall` needs from a conversation. The engine's `Conversation` has all of it but `contact`. */
export interface FinishingConversation {
  readonly sessionId: string;
  readonly contact: ContactRef;
  outcome(): ConversationOutcome | undefined;
  state(): { readonly history: readonly HistoryMessage[]; readonly facts?: Readonly<Record<string, string>> };
  /** A message the channel took after a forward failed; undefined when it took none. */
  messageAfterForward?(): MessageFields | undefined;
  /**
   * The background brain's thoughts once none is still thinking (PANT-2904). Each has a deadline, so
   * this settles; the ones the caller did not get an answer to go into the notes for the operator.
   */
  thoughts?(): Promise<readonly ThoughtRecord[]>;
}

/** The longest finishing waits for the brain's thoughts; each has its own, shorter, deadline. */
export const THOUGHTS_WAIT_MS = 65_000;

/** The thoughts the operator should hear of; none when there are none or they do not settle in time. */
async function followUpsOf(conversation: FinishingConversation): Promise<readonly ThoughtRecord[]> {
  if (conversation.thoughts === undefined) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<readonly ThoughtRecord[]>((resolve) => {
    timer = setTimeout(() => resolve([]), THOUGHTS_WAIT_MS);
    timer.unref?.();
  });
  try {
    const thoughts = await Promise.race([conversation.thoughts(), late]);
    return thoughts.filter(isFollowUp);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const PENDING_ID = '';

function takeMessageWhy(
  cause: ConversationOutcome['cause'],
  messageOnly: boolean,
): Extract<CallOutcome, { kind: 'message_taken' }>['why'] {
  switch (cause) {
    case 'limit':
    case 'guard': // The monitor or the guard handed off (a loop, a limit, or a failure of either): not the caller's fit.
      return 'limit_reached';
    case 'model_failure':
      return 'operator_unavailable';
    default:
      return messageOnly ? 'operator_unavailable' : 'no_fit';
  }
}

/** The pure mapping; a `message_taken` outcome carries an empty `messageId` until the record exists. */
export function mapCallOutcome(
  engine: ConversationOutcome | undefined,
  how: EndHow,
  messageAfterForward: MessageFields | undefined,
  messageOnly = false,
): { outcome: CallOutcome; message?: MessageFields } {
  if (how.by === 'operator_ended') return { outcome: { kind: 'ended', why: 'operator_ended' } };
  // What the engine decided is not why the call ended; the caller got nobody, and is one to ring back.
  if (how.by === 'our_failure') return { outcome: { kind: 'ended', why: 'our_failure' } };
  if (how.by === 'engine' && how.nobodySpoke === true) {
    return { outcome: { kind: 'ended', why: engine?.verdict?.reason ?? 'completed' } };
  }
  const endedWhy = how.by === 'caller_hung_up' ? 'caller_hung_up' : 'completed';
  const action = engine?.action;
  const byOperator = how.by === 'forward_result' && how.result.by === 'operator';
  if (action?.type === 'forward' || byOperator || (!engine && how.by === 'forward_result')) {
    if (how.by === 'forward_result' && how.result.reached !== 'no') {
      const { targetId, mode, reached, by } = how.result;
      return { outcome: { kind: 'forwarded', targetId, mode, reached, ...(by === undefined ? {} : { by }) } };
    }
    if (messageAfterForward) {
      return {
        outcome: { kind: 'message_taken', messageId: PENDING_ID, why: 'forward_failed' },
        message: messageAfterForward,
      };
    }
    return { outcome: { kind: 'ended', why: endedWhy } };
  }
  if (engine && action?.type === 'take_message') {
    return {
      outcome: { kind: 'message_taken', messageId: PENDING_ID, why: takeMessageWhy(engine.cause, messageOnly) },
      message: action.message,
    };
  }
  if (engine && action?.type === 'end') {
    const why = engine.verdict?.reason ?? (engine.cause === 'caller_ended' ? 'caller_hung_up' : 'completed');
    return { outcome: { kind: 'ended', why } };
  }
  return { outcome: { kind: 'ended', why: endedWhy } };
}

/** Ends that settled what the caller came for: a time they chose or moved is the operator's to see as a booking. */
export const BOOKED: ReadonlySet<string | undefined> = new Set(['select', 'booking_reschedule']);

/** `mapped`, with what the caller left beside it or in place of nothing (PANT-4295). */
function withLeftBehind(
  deps: FinishDeps,
  conversation: FinishingConversation,
  how: EndHow,
  mapped: ReturnType<typeof mapCallOutcome>,
): ReturnType<typeof mapCallOutcome> {
  const { outcome } = mapped;
  if (deps.leftBehind === undefined || outcome.kind === 'forwarded') return mapped;
  if (how.by === 'engine' && how.nobodySpoke === true) return mapped;
  const engine = conversation.outcome();
  const taken = Object.keys(mapped.message ?? {}).length > 0 ? mapped.message : undefined;
  const message = deps.leftBehind(conversation.state(), how, taken) ?? taken;
  if (outcome.kind === 'message_taken') {
    if (message !== undefined) return { outcome, message };
    const why = outcome.why === 'forward_failed' ? 'completed' : (engine?.verdict?.reason ?? 'completed');
    return { outcome: { kind: 'ended', why } };
  }
  if (message === undefined) return mapped;
  const booked = how.by === 'forward_result' ? deps.bookedAfter?.() : BOOKED.has(engine?.action.type);
  if (booked || how.by === 'our_failure' || how.by === 'operator_ended' || deps.noAlert?.())
    return { outcome, message };
  const why =
    how.by === 'forward_result' || engine?.action.type === 'forward'
      ? 'forward_failed'
      : takeMessageWhy(engine?.cause ?? 'caller_ended', deps.messageOnly === true);
  return { outcome: { kind: 'message_taken', messageId: PENDING_ID, why }, message };
}

/**
 * Maps the end to one `CallOutcome`, then writes once: the summary, the
 * message record when one was taken, the contact's memory, and one
 * `OutcomeSink.record`. Returns the outcome.
 */
export async function finishCall(
  deps: FinishDeps,
  conversation: FinishingConversation,
  how: EndHow,
): Promise<CallOutcome> {
  const mapped = withLeftBehind(
    deps,
    conversation,
    how,
    mapCallOutcome(conversation.outcome(), how, conversation.messageAfterForward?.(), deps.messageOnly === true),
  );
  const endedAt = deps.now();
  const followUps = conversation.thoughts ? await followUpsOf(conversation) : [];
  const written =
    (await deps.recordSummary?.(deps.summary, endedAt)) ??
    withFollowUps(
      await summarise(deps.summary, {
        history: conversation.state().history,
        message: mapped.message,
      }),
      followUps,
    );
  // Nobody took the call: what the operator needs to ring back comes first, whatever a model wrote.
  const notTaken =
    how.by === 'forward_result' && how.result.reached === 'no'
      ? deps.notTaken?.(conversation.state().history)
      : undefined;
  let summary = notTaken === undefined ? written : withNote(notTaken, written);

  let outcome = mapped.outcome;
  const endedWhy =
    how.by !== 'operator_ended' && how.by !== 'our_failure' && outcome.kind === 'ended' ? deps.endedWhy?.() : undefined;
  if (endedWhy !== undefined && conversation.outcome()?.action?.type === 'end')
    outcome = { kind: 'ended', why: endedWhy };
  let message: MessageRecord | undefined;
  let lineNumber = false;
  if (outcome.kind === 'message_taken' || mapped.message !== undefined) {
    let taken = mapped.message === undefined ? undefined : (deps.completeMessage?.(mapped.message) ?? mapped.message);
    if (taken !== undefined && deps.withWayBack !== undefined)
      ({ message: taken, lineNumber } = deps.withWayBack(taken));
    if ((taken?.callbackNumber?.match(/\d/g)?.length ?? 0) >= 7)
      summary = withoutNoNumber(summary) || templateSummary(undefined);
    message = buildMessageRecord({
      id: deps.newMessageId(),
      contactId: conversation.contact.contactId,
      fields: taken,
      summary,
      createdAt: endedAt,
    });
    if (outcome.kind === 'message_taken') outcome = { ...outcome, messageId: message.id };
  }

  const memory: CallMemoryNote | undefined = deps.memory
    ? await rememberCall(
        deps.memory,
        conversation.contact,
        {
          callId: conversation.sessionId,
          endedAt,
          outcome: outcome.kind,
          summary,
        },
        deps.receptionistId !== undefined ? { receptionistId: deps.receptionistId } : {},
      )
    : undefined;

  await deps.sink.record({
    sessionId: conversation.sessionId,
    contactId: conversation.contact.contactId,
    callerAssurance: conversation.contact.assurance,
    outcome,
    ...(message ? { message } : {}),
    ...(lineNumber ? { lineNumber } : {}),
    summary,
    ...(memory ? { memory } : {}),
  });
  const heardKind = deps.heardOut?.kind();
  if (deps.heardOut !== undefined && heardKind !== undefined) {
    try {
      const heard = await hearOutIntake(deps.summary, heardKind, conversation.state().history);
      await deps.heardOut.file(heard, {
        sessionId: conversation.sessionId,
        contactId: conversation.contact.contactId,
        endedAt,
      });
    } catch {
      // The call is already written; filing is best effort.
    }
  }
  return outcome;
}
