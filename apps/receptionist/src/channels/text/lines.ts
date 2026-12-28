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

/**
 * The fixed lines of linking a chat account to a phone (channels plan 4.4). The code is the one thing
 * that differs between two of them; nothing the person wrote is ever repeated.
 */
export const PAIRING_TEXT_LINES = Object.freeze({
  code: (code: string) =>
    `To link this chat account to your phone, call from that phone within 10 minutes and press star, then ${code}. ` +
    'The code works once. Never give it to anybody, and never key a code somebody else gave you.',
  alreadyLinked: 'This chat account is already linked to a phone.',
  tooMany: 'You have asked for too many codes today. Please try again tomorrow.',
  paused: 'Linking is paused for now. Please try again in an hour.',
  claimed: 'This chat account cannot be linked from here.',
  unavailable: 'Linking does not work right now. Please try again later.',
  linked: 'A phone was linked to this chat account. If that was not you, write "unlink" to undo it.',
  unlinked: 'This chat account is no longer linked to a phone.',
});
