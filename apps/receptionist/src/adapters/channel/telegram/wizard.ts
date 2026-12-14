// Wizard step for `channel.telegram` (c4-telegram-adapter, D45, C4.85): how to create the bot, the
// token with masked input, and where notices go. Both are checked offline before anything is stored.
import type { WizardStep } from '@cardea/conversation';
import { isValidTelegramChatId, isValidTelegramToken, TELEGRAM_SECRETS } from './settings.js';

export const TELEGRAM_WIZARD_STEP: WizardStep = {
  id: 'telegram',
  title: 'Telegram',
  help: [
    'Create a Telegram bot for this receptionist:',
    '1. In Telegram, open the chat with @BotFather (the account with the blue check mark) and send /newbot.',
    '2. Give it a display name, then a username that ends in "bot".',
    '3. Copy the token BotFather answers with (a number, a colon, then letters and digits).',
    '4. Send /setjoingroups to BotFather, choose the bot and pick Disable: the receptionist only talks in direct messages.',
    '',
    'To get notices in Telegram (optional):',
    '5. Open a chat with your new bot and press Start. A bot cannot write to you first, so without this no notice arrives.',
    '6. Find your own account number. In Telegram Desktop turn on Settings > Advanced > Experimental settings > "Show Peer IDs in Profile", then open your profile.',
    '   In Telegram Web open Saved Messages: the number is at the end of the address, after the #.',
    '',
    'Give each receptionist its own bot: two that share one take messages from each other.',
    'By default a notice carries no caller text.',
  ].join('\n'),
  fields: [
    { name: TELEGRAM_SECRETS.BOT_TOKEN, label: 'Bot token from BotFather', kind: 'secret', required: true },
    {
      name: TELEGRAM_SECRETS.NOTICE_DESTINATION,
      label: 'Notice destination (your account number, stored in secrets)',
      kind: 'secret',
      required: false,
    },
  ],
  check(answers) {
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    if (!isValidTelegramToken(str(answers[TELEGRAM_SECRETS.BOT_TOKEN]))) {
      return 'The bot token must be a number, a colon and at least 30 letters and digits, as BotFather sent it.';
    }
    const destination = str(answers[TELEGRAM_SECRETS.NOTICE_DESTINATION]);
    if (destination !== '' && !isValidTelegramChatId(destination)) {
      return 'The notice destination must be a Telegram account number, not a username.';
    }
    return undefined;
  },
};
