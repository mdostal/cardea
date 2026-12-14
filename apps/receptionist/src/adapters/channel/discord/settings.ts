// Strict settings and secret definitions for `channel.discord` (c4-discord-adapter, plan section 4.7).
// No raw Discord user id or channel id is ever stored in the settings document:
// the notice destination is kept in the receptionist's secret namespace alongside the bot token.
import { z } from 'zod';

export const DISCORD_CHANNEL_ID = 'channel.discord';

export const DISCORD_SECRETS = Object.freeze({
  BOT_TOKEN: 'BOT_TOKEN',
  NOTICE_DESTINATION: 'NOTICE_DESTINATION',
} as const);

export const DiscordSettingsSchema = z.strictObject({});

export type DiscordSettings = z.infer<typeof DiscordSettingsSchema>;

/**
 * Offline shape check for a Discord bot token: three dot-separated base64url segments
 * (`<bot-id-b64>.<timestamp-b64>.<hmac-b64>`), at least 50 characters total.
 */
export function isValidDiscordBotToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/.test(value) && value.length >= 50;
}

/** Offline shape check for a Discord channel or DM snowflake id (17 to 20 decimal digits). */
export function isValidDiscordNoticeDestination(value: string): boolean {
  return /^\d{17,20}$/.test(value);
}
