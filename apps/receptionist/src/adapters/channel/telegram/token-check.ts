// The live check of a Telegram bot token in setup (PANT-3360): it asks Telegram who the bot is, through the
// client the channel itself uses (chat-sdk/telegram.ts), so Cardea has one piece of code that talks to
// Telegram. Nothing is changed or stored. The check still sends the token to Telegram: that is what is asked.
import type { GuideCheckResult } from '@cardea/conversation';
import { type TelegramTransport, telegramBotOf } from '../chat-sdk/index.js';
import { TELEGRAM_SECRETS } from './settings.js';

/** How long the check waits for Telegram, as every guide check does. */
const CHECK_TIMEOUT_MS = 10_000;
/** The guide step that shows the token, to do again when Telegram refuses it. */
const TOKEN_STEP = 2;
/** What the SDK throws when Telegram answered and said no to this token. */
const REFUSED = new Set(['AuthenticationError', 'ResourceNotFoundError', 'PermissionError', 'ValidationError']);

/** `transport` is the test seam of the channel itself; left out, the real Telegram is asked. */
export async function checkTelegramToken(
  values: Readonly<Record<string, string>>,
  transport?: TelegramTransport,
): Promise<GuideCheckResult> {
  try {
    await telegramBotOf(values[TELEGRAM_SECRETS.BOT_TOKEN] ?? '', {
      timeoutMs: CHECK_TIMEOUT_MS,
      ...(transport === undefined ? {} : { transport }),
    });
    return { ok: true, detail: 'Telegram accepted the key.' };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (REFUSED.has(name))
      return { ok: false, reason: 'Telegram did not accept the key: it did not know this token.', redo: TOKEN_STEP };
    if (name === 'AdapterRateLimitError')
      return {
        ok: false,
        reason: 'Telegram is busy, so the key could not be checked now. Try again in a minute.',
        redo: 0,
      };
    // Not reached, or no answer in time: the caller says so in plain words (wizard/guide.ts).
    throw error;
  }
}
