// Strict settings and secret definitions for `channel.telegram` (c4-telegram-adapter, plan section 4.7).
// There is nothing to set: the channel only polls. The notice destination is an account id, so it is
// kept with the token in the receptionist's secret namespace and never in the settings document.
import { z } from 'zod';

export const TELEGRAM_CHANNEL_ID = 'channel.telegram';

export const TELEGRAM_SECRETS = Object.freeze({
  BOT_TOKEN: 'BOT_TOKEN',
  NOTICE_DESTINATION: 'NOTICE_DESTINATION',
} as const);

export const TelegramSettingsSchema = z.strictObject({});

/** Offline shape check for a bot token: the bot's number, a colon, and the secret part. */
export function isValidTelegramToken(value: string): boolean {
  return /^\d{6,16}:[A-Za-z0-9_-]{30,64}$/.test(value);
}

/** Offline shape check for a chat id: a number, negative for a group. */
export function isValidTelegramChatId(value: string): boolean {
  return /^-?[1-9]\d{4,19}$/.test(value);
}
