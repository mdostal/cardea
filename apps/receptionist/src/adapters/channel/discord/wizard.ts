// Wizard step for `channel.discord` (c4-discord-adapter, D45, C4.92).
// Prints the exact steps to create the Discord bot, asks for the bot token with masked input,
// validates its shape offline before anything is stored, and asks for the notice destination.
import type { WizardStep } from '@cardea/conversation';
import { DISCORD_SECRETS, isValidDiscordBotToken, isValidDiscordNoticeDestination } from './settings.js';

export const DISCORD_WIZARD_STEP: WizardStep = {
  id: 'discord',
  title: 'Discord',
  help: [
    'Make a Discord bot for this receptionist. It connects outward, so no public address is needed:',
    '1. Open https://discord.com/developers/applications and choose "New Application".',
    '2. Under "Bot", choose "Reset Token" and copy the token. Leave the three privileged intents off: they are not used.',
    '3. Under "OAuth2", tick "bot" in the URL generator, open the address it gives and add the bot to a server.',
    '   People can write to the bot directly once they share a server with it.',
    '4. For notices, give your own account number: turn on Developer Mode in your Discord settings (Advanced),',
    '   then right-click your name and choose "Copy User ID". You must share a server with the bot. Leave it empty for none.',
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
      label: 'Where notices go (your account number or a channel number, kept with the secrets)',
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
      return 'Where notices go must be a Discord number of 17 to 20 digits.';
    }
    return undefined;
  },
};
