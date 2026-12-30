// What leaves for an outside person (s46-gate, D179): the permit a channel's sending function takes, and what comes
// back when nothing left or nobody can say. A permit is made by the gate only (`outgoing/gate.ts`), for one text, one
// thread and one set of recipients, and works once. The sending function spends it with `handOver`
// (`outgoing/permit.ts`) right before it calls the service.
import { NotSentError } from './send-approvals.js';

declare const permitBrand: unique symbol;
/** The gate's yes to one message. Opaque: only `handOver` can use it. */
export interface SendPermit {
  readonly [permitBrand]: true;
}

/** What a sending function is about to give the service. */
export interface Handing {
  /** The thread or conversation it goes into; empty for a message that starts one. */
  readonly thread: string;
  readonly text: string;
  /** Every address it goes to, where the service is told addresses. */
  readonly recipients?: readonly string[];
}

/** The gate stopped the message: nothing left. The message says why in words for the operator. */
export class StoppedError extends NotSentError {
  constructor(reason: string) {
    super(reason);
    this.name = 'StoppedError';
  }
}

/** The message was handed to the service and no answer says what became of it. It counts as sent. */
export class SendUnknownError extends Error {
  constructor(
    readonly sendId: string,
    /** The text that may have left. */
    readonly text: string,
    channelId: string,
  ) {
    super(
      `It is not known whether the message on ${channelId} went out. It counts as sent and is not sent again. Look on ${channelId}, then say so: cardea outgoing settle <receptionist> ${sendId} --left yes, or --left no.`,
    );
    this.name = 'SendUnknownError';
  }
}
