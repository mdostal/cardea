// What the operator's surfaces may do to a live call (ui-takeover-ops), and what it answers. These
// types sit beside the service, not in the operations layer, so nothing a conversation runs on
// imports an operation.

/** The surface an action came through, and the caller's token id when it had one; never a token value. */
export interface TakeoverActor {
  via: 'cli' | 'api' | 'mcp';
  tokenId?: string;
  client?: string;
}

/** Who answers the caller: the model, or the operator who took the conversation. */
export type TakeoverMode = 'model' | 'operator';

/**
 * Why an action was refused, each with its fixed message. No message repeats a line, a target or
 * anything the caller said.
 */
export const TAKEOVER_REFUSALS = Object.freeze({
  not_live: 'this receptionist has no live call with that id that can still be steered.',
  unsupported_by_runtime: 'the voice runtime of this call cannot speak a line of the operator.',
  already_taken: 'an operator already holds this conversation.',
  not_taken: 'no operator holds this conversation.',
  unknown_target: 'that is not the id of a configured forward target.',
  no_target: 'no forward target is configured.',
  message_only: 'a forward already failed on this call; it is not put through again.',
  forward_in_meeting: 'a meeting is not put through to anyone; join it yourself, or leave it handed over.',
  line_refused: 'the line was refused.',
});
export type TakeoverRefusal = keyof typeof TAKEOVER_REFUSALS;

export class TakeoverError extends Error {
  override readonly name = 'TakeoverError';
  constructor(
    readonly code: TakeoverRefusal,
    message: string = TAKEOVER_REFUSALS[code],
  ) {
    super(message);
  }
}

/** A configured forward target as an operator sees it. */
export interface ForwardTargetView {
  id: string;
  label: string;
}

/** The live controls of one receptionist. Every method rejects with a `TakeoverError` when it changes nothing. */
export interface TakeoverAccess {
  /** Speaks one line to the caller now, word for word, whoever holds the conversation. */
  say(sessionId: string, line: string, by: TakeoverActor): Promise<{ mode: TakeoverMode }>;
  /** Pauses the model: what it was about to say is dropped, and the operator answers. */
  take(sessionId: string, by: TakeoverActor): Promise<void>;
  /** Hands the conversation back to the model. */
  release(sessionId: string, by: TakeoverActor): Promise<void>;
  /**
   * Where `forward` without a target would put this call: the first configured target, by its id and
   * its label. Null when none is configured or the session cannot be put through. Never a number.
   */
  forwardTarget(sessionId: string): Promise<ForwardTargetView | null>;
  /** Every target the operator may name for this call, the first one first; empty where it cannot be put through. */
  forwardTargets(sessionId: string): Promise<readonly ForwardTargetView[]>;
  /** Puts the call through to a configured target, by default the first. Resolves once the channel was told, not when somebody answers. */
  forward(
    sessionId: string,
    targetId: string | undefined,
    by: TakeoverActor,
  ): Promise<{ targetId: string; simulated: boolean }>;
  /** Speaks the closing line and ends the call. `changed` is false when the operator had already ended it. */
  end(sessionId: string, by: TakeoverActor): Promise<{ changed: boolean }>;
}
