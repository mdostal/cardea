// The approvals capability (PANT-3807, cardea#726): before Cardea sends something in the owner's name,
// the owner sees the exact text in an approval service and says yes or no there, never in the conversation
// with the outside person. `send_approvals.human_review` is the first adapter (github.com/mdostal/human-review).
// The shape follows that service's API: one request per exact text, used once, then the result reported.

/** Who the other person is to the owner; the approval service asks for it on every message. */
export type ApprovalContactType = 'existing-client' | 'lead' | 'peer' | 'vendor' | 'personal' | 'other';

/** One message of the conversation the request is about, as the approver sees it. */
export interface ApprovalThreadMessage {
  readonly from: string;
  readonly at: string;
  readonly text: string;
  /** True for what the owner's side sent. */
  readonly mine: boolean;
}

/** What the thread alone does not show (s46-approve): the approval counts on top of exactly this. */
export interface ApprovalElsewhere {
  /** Messages of the owner's side without an answer yet, on any channel; words only where the asking side may see them. */
  readonly unanswered: readonly {
    readonly channel: string;
    readonly at: string;
    /** Another of the owner's assistants wrote it. */
    readonly byAnother: boolean;
    readonly text?: string;
  }[];
  /** What the other person wrote on other channels since the text was drafted. */
  readonly newer: readonly { readonly channel: string; readonly at: string }[];
  /** What could not be read, a sentence each. */
  readonly unread: readonly string[];
}

/** A message Cardea wants to send in the owner's name. */
export interface ApprovalAsk {
  /** The same key with the same content returns the same request; a changed text is a new key. */
  readonly key: string;
  readonly channel: string;
  readonly account: string;
  readonly to: readonly string[];
  readonly subject?: string;
  readonly body: string;
  /** Why it is being sent, in a sentence (the service wants at least fifteen characters). */
  readonly why: string;
  readonly contactType: ApprovalContactType;
  readonly elsewhere?: ApprovalElsewhere;
  /** The conversation it answers, or none for a new message. */
  readonly thread?: {
    readonly id: string;
    /** A fingerprint of what was heard last; the request stops counting once it changes. */
    readonly state: string;
    readonly unanswered: boolean;
    readonly messages: readonly ApprovalThreadMessage[];
  };
}

export type ApprovalState = 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled' | 'replaced' | 'used';

export interface ApprovalStatus {
  readonly requestId: string;
  readonly requestHash: string;
  readonly state: ApprovalState;
  /** Set when the approver edited the text: the request that holds the edited text. */
  readonly replacedBy?: string;
  /** A code the service gave, such as `thread-changed`. */
  readonly reason?: string;
}

/** What was approved, handed out once. */
export interface ApprovedContent {
  readonly body: string;
  readonly to: readonly string[];
  readonly subject?: string;
}

export type ApprovalOutcome = 'sent' | 'failed' | 'unknown';

/** The code of an ask that was never filed: more is open with this person than the service can show. */
export const TOO_MUCH_OPEN = 'too-much-open';

/** A refusal or failure of the approval service; `unreachable` when it could not be reached at all. */
export class ApprovalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApprovalError';
  }
}

export interface ApprovalsClient {
  ask(ask: ApprovalAsk): Promise<ApprovalStatus>;
  status(requestId: string): Promise<ApprovalStatus>;
  /** Hands out the approved content once; `threadState` must match what the request was filed with. */
  use(requestId: string, requestHash: string, threadState: string): Promise<ApprovedContent>;
  result(requestId: string, outcome: ApprovalOutcome, note?: string): Promise<void>;
}

/**
 * A send that was refused before anything left (PANT-3807): the result reported is `failed`. Any other
 * error from a send may have come after the message left, and is reported as `unknown`, never retried.
 */
export class NotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSentError';
  }
}

/** A held mail draft as the mailbox holds it now: what an approval is asked for and checked against. */
export interface HeldDraftContent {
  readonly text: string;
  readonly to: readonly string[];
  readonly subject?: string;
  /** How many attachments the draft carries; Human Review holds no attachments, so any means no send. */
  readonly attachments?: number;
}
