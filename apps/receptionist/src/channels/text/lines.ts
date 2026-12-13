// The fixed lines of a text channel (c4-channel-message-contract). None is model-written, and none
// carries anything the other party wrote.

export const TEXT_LINES = Object.freeze({
  /** A mention in a shared channel, once per thread. */
  mention: 'I only take conversations in a direct message. Please write to me directly.',
  /** Anyone writing to an `operator_only` channel, once per author per day. */
  operatorOnly: 'This account does not take messages from guests.',
  /** Over a flood limit, once per window. */
  flood: 'You have sent a lot of messages. Please wait a while before writing again.',
  /** The receptionist cannot take a session now (its recording question is unanswered, or it is not set up). */
  unavailable: 'I cannot take a message here right now. Please try again later.',
  /** A message with files: they are never opened. */
  files: 'I cannot read files or attachments here; please write the message as text.',
});
