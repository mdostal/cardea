// The live check of a Telegram bot token in setup goes through the channel's own client (D266): the same
// transport seam the channel tests use stands in for Telegram here.
import { describe, expect, it } from 'vitest';
import { telegramBotOf } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { telegramChannelDescriptor } from '../../../../src/adapters/channel/telegram/descriptor.js';
import { checkTelegramToken } from '../../../../src/adapters/channel/telegram/token-check.js';
import { telegramGuide } from '../../../../src/adapters/provider-guides.js';
import { FAKE_BOT, FakeTelegram } from '../../../support/fake-telegram.js';

const TOKEN = '123456:test-token-not-a-real-one';
const named = (name: string, message: string) => Object.assign(new Error(message), { name });

describe('the Telegram token check', () => {
  it('asks who the bot is, once, and changes nothing', async () => {
    const fake = new FakeTelegram();
    expect(await checkTelegramToken({ BOT_TOKEN: TOKEN }, fake.transport)).toEqual({
      ok: true,
      detail: 'Telegram accepted the key.',
    });
    expect(fake.calls.map((call) => call.method)).toEqual(['getMe']);
    expect(await telegramBotOf(TOKEN, { transport: fake.transport })).toEqual(FAKE_BOT);
  });

  it('says in plain words that Telegram did not know the token, with the step to do again', async () => {
    for (const name of ['AuthenticationError', 'ResourceNotFoundError']) {
      const fake = new FakeTelegram({ fail: { getMe: named(name, 'Unauthorized') } });
      expect(await checkTelegramToken({ BOT_TOKEN: TOKEN }, fake.transport)).toEqual({
        ok: false,
        reason: 'Telegram did not accept the key: it did not know this token.',
        redo: 2,
      });
    }
  });

  it('leaves a failed connection to the caller, with the token taken out of the message', async () => {
    const fake = new FakeTelegram({ fail: { getMe: named('NetworkError', `could not post to /bot${TOKEN}/getMe`) } });
    const thrown = await checkTelegramToken({ BOT_TOKEN: TOKEN }, fake.transport).catch((error: Error) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe('NetworkError');
    expect((thrown as Error).message).not.toContain(TOKEN);
    expect((thrown as Error).message).not.toContain(TOKEN.split(':')[1]);
  });

  it('is the check of the channel’s guide, and the shared guide table holds no second one', () => {
    expect(typeof telegramChannelDescriptor().guide?.check).toBe('function');
    expect(telegramChannelDescriptor().guide?.checkFields).toEqual(['BOT_TOKEN']);
    expect(telegramGuide.check).toBeUndefined();
  });
});
