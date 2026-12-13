// The limits of a text channel (c4-channel-message-contract, plan section 4.1): idle time and the
// flood limits, with their defaults and hard upper bounds. The settings of `c4-channels-settings-ops`
// feed them; here they are plain options. A limit set to `null` is off (the console, which is the
// operator's own terminal).

export interface TextChannelLimits {
  /** Minutes with no message from the party before the session ends. */
  idleMinutes: number | null;
  /** Inbound messages one contact may send in a minute. */
  messagesPerMinute: number | null;
  /** Sessions one contact may begin in a day. */
  sessionsPerDay: number | null;
  /** New sessions the whole connection may begin in a day. */
  connectionSessionsPerDay: number | null;
}

export const TEXT_LIMIT_DEFAULTS: Readonly<TextChannelLimits> = Object.freeze({
  idleMinutes: 30,
  messagesPerMinute: 20,
  sessionsPerDay: 10,
  connectionSessionsPerDay: 200,
});

/**
 * The hard upper bounds. Idle time may be raised to four hours; the flood limits guard cost, so a
 * setting may lower them and never raise them above the defaults.
 */
export const TEXT_LIMIT_MAXIMUMS: Readonly<Record<keyof TextChannelLimits, number>> = Object.freeze({
  idleMinutes: 240,
  messagesPerMinute: 20,
  sessionsPerDay: 10,
  connectionSessionsPerDay: 200,
});

/** Every limit off: the console channel. */
export const TEXT_LIMITS_OFF: Readonly<TextChannelLimits> = Object.freeze({
  idleMinutes: null,
  messagesPerMinute: null,
  sessionsPerDay: null,
  connectionSessionsPerDay: null,
});

/** The text inbound cap: longer messages are cut before the engine sees them. */
export const INBOUND_TEXT_CAP = 4000;

/** How many messages one reply may become before the rest is cut. */
export const MAX_REPLY_PARTS = 3;

export class TextLimitError extends RangeError {
  override readonly name = 'TextLimitError';
}

/** The limits with the defaults filled in; a value that is not a whole number from 1 to its bound is refused. */
export function textLimits(given: Partial<TextChannelLimits> = {}): Readonly<TextChannelLimits> {
  const out = { ...TEXT_LIMIT_DEFAULTS, ...given };
  for (const key of Object.keys(TEXT_LIMIT_MAXIMUMS) as (keyof TextChannelLimits)[]) {
    const value = out[key];
    if (value === null) continue;
    const max = TEXT_LIMIT_MAXIMUMS[key];
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new TextLimitError(`${key} must be a whole number from 1 to ${max}, or off`);
    }
  }
  return Object.freeze(out);
}
