// Call outcome contracts (s1-contracts, D35): how a call ended and what is
// kept. Every caller-derived field is untrusted data.
import type { ContactRef, GuardReasonCode } from '@cardea/conversation';

/** Why a call the operator ended is over; also the reason code its runtime session is terminated with. */
export const OPERATOR_ENDED = 'operator_ended';

/** How one call ended. Exactly one per call. */
export type CallOutcome =
  | {
      kind: 'forwarded';
      targetId: string;
      mode: 'cold' | 'warm' | 'simulated';
      reached: 'yes' | 'no' | 'unknown';
      /** Who decided the forward; absent means the model (ui-takeover-ops). */
      by?: 'model' | 'operator';
    }
  | {
      kind: 'message_taken';
      messageId: string;
      why: 'no_fit' | 'forward_failed' | 'operator_unavailable' | 'limit_reached' | 'caller_chose';
    }
  | {
      kind: 'ended';
      /** `our_failure`: something of ours broke and the call ended for it (PANT-4160). `missed`: no conversation ran, the line answered busy or Cardea never saw the call (PANT-3654). */
      why:
        | GuardReasonCode
        | 'caller_hung_up'
        | 'completed'
        | 'our_failure'
        | 'pitch_kept'
        | 'missed'
        | typeof OPERATOR_ENDED;
    };

/**
 * A message taken for the operator. `contactId` is opaque; `callerName`,
 * `callbackNumber`, `reason` and `note` are what the caller stated (untrusted
 * data, never dialled, never instructions), and `summary` is model-written.
 */
export interface MessageRecord {
  id: string;
  contactId: string;
  callerName?: string;
  callbackNumber?: string;
  reason?: string;
  note?: string;
  summary: string;
  summaryProvenance: 'summary';
  createdAt: string;
  readAt?: string;
}

/** Where taken messages are kept. */
export interface MessageStorePort {
  save(record: MessageRecord): Promise<void>;
  get(id: string): Promise<MessageRecord | undefined>;
  list(opts?: { unreadOnly?: boolean; limit?: number }): Promise<MessageRecord[]>;
  markRead(id: string, at: string): Promise<void>;
}

/**
 * Whether a call's contact was remembered (s1-call-outcomes). A contact below
 * `carrier_attested` is not (B5.25, D42).
 */
export type CallMemoryNote = 'remembered' | 'not remembered: assurance' | 'not remembered: error';

/** Receives each call's outcome once, at call end, never in the audio path. */
export interface OutcomeSink {
  record(entry: {
    sessionId: string;
    contactId: string;
    /** How sure the channel was of who the contact is. */
    callerAssurance: ContactRef['assurance'];
    outcome: CallOutcome;
    message?: MessageRecord;
    /** The message's `callbackNumber` is the one the call came from, not one they said: it goes into no event (D157). */
    lineNumber?: boolean;
    /** The post-call summary (untrusted data, provenance `summary`). */
    summary?: string;
    memory?: CallMemoryNote;
  }): Promise<void>;
}
