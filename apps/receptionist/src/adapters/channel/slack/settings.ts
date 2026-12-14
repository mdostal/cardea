// Strict settings and secret definitions for `channel.slack` (c4-slack-adapter, plan section 4.7).
// No raw Slack workspace id, user id or channel id is ever stored in the settings document:
// the notice destination is kept in the receptionist's secret namespace alongside the tokens.
import { z } from 'zod';

export const SLACK_CHANNEL_ID = 'channel.slack';

export const SLACK_SECRETS = Object.freeze({
  BOT_TOKEN: 'BOT_TOKEN',
  APP_TOKEN: 'APP_TOKEN',
  SIGNING_SECRET: 'SIGNING_SECRET',
  NOTICE_DESTINATION: 'NOTICE_DESTINATION',
} as const);

export const SlackSettingsSchema = z.strictObject({
  mode: z.enum(['socket', 'webhook']).default('socket'),
});

export type SlackSettings = z.infer<typeof SlackSettingsSchema>;

/** Offline shape check for a Slack bot token (`xoxb-...`). */
export function isValidBotToken(value: string): boolean {
  return /^xoxb-[A-Za-z0-9-]+$/.test(value) && value.length >= 15;
}

/** Offline shape check for a Slack app-level token (`xapp-...`). */
export function isValidAppToken(value: string): boolean {
  return /^xapp-[0-9]+-[A-Za-z0-9-]+$/.test(value) && value.length >= 15;
}

/** Offline shape check for a Slack signing secret. */
export function isValidSigningSecret(value: string): boolean {
  return /^[A-Za-z0-9]{16,128}$/.test(value);
}

/** Offline shape check for a Slack channel or DM destination id (`C...`, `D...`, `G...`). */
export function isValidNoticeDestination(value: string): boolean {
  return /^[CDG][A-Z0-9]{6,}$/.test(value);
}
