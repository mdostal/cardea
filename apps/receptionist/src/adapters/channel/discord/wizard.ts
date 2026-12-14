// Wizard step for `channel.discord` (c4-discord-adapter, D45, C4.92).
// Prints the exact steps to create the Discord bot, asks for the bot token with masked input,
// validates its shape offline before anything is stored, and asks for the notice destination.
import type { WizardStep } from '@cardea/conversation';
import {
  DISCORD_SECRETS,
  isValidDiscordBotToken,
  isValidDiscordNoticeDestination,
} from './settings.js';

export const DISCORD_WIZARD_STEP: WizardStep = {
  id: 'discord',
  title: 'Discord',
  help: [
    'Create a Discord bot for your receptionist (outbound gateway only; no public address needed):',
    '1. Open https://discord.com/developers/applications and choose "New Application".',
    '2. Under Bot, create the bot user and copy the Bot Token (reset it if needed).',
    '3. Keep privileged intents off — Cardea requests only DirectMessages and GuildMessages.',
    '4. Under OAuth2 -> URL Generator, select the "bot" scope with Send Messages and invite the bot to a shared server (or enable User Install) so guests can send it a direct message.',
    '5. Copy a Discord channel or DM snowflake id (17-20 digits) as the notice destination if you want operator notices in Discord. By default notices carry no caller text.',
  ].join('\n'),
  fields: [
    {
      name: DISCORD_SECRETS.BOT_TOKEN,
      label: 'Discord Bot Token',
      kind: 'secret',
      required: true,
    },
    {
      name: DISCORD_SECRETS.NOTICE_DESTINATION,
      label: 'Notice destination (Discord channel or DM id, stored in secrets)',
      kind: 'secret',
      required: false,
    },
  ],
  check(answers) {
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const botToken = str(answers[DISCORD_SECRETS.BOT_TOKEN]);
    if (!isValidDiscordBotToken(botToken)) {
      return 'Bot token must be a valid Discord bot token (three dot-separated segments, at least 50 characters).';
    }
    const dest = str(answers[DISCORD_SECRETS.NOTICE_DESTINATION]);
    if (dest !== '' && !isValidDiscordNoticeDestination(dest)) {
      return 'Notice destination must be a Discord channel or DM snowflake id (17 to 20 digits).';
    }
    return undefined;
  },
};
