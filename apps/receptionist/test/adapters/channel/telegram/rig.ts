// One receptionist with `channel.telegram`, for its tests (c4-telegram-adapter): the real adapter and
// the SDK's real polling loop under the real runner, host, engine and guard of `textRig`, over a fake
// Bot API. The clock is the rig's, the model is a scripted fake, and nothing reaches a network.
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { TELEGRAM_CHANNEL_ID } from '../../../../src/adapters/channel/telegram/settings.js';
import { type TextRigOptions, textRig } from '../../../channels/text/rig.js';
import { FakeTelegram, type FakeTelegramOptions, fakeTelegramToken } from '../../../support/fake-telegram.js';

export const NOTICES_TO = '7000099';

export async function telegramRig(
  opts: Omit<TextRigOptions, 'parts' | 'channelId'> & { fake?: FakeTelegramOptions; token?: string } = {},
) {
  const { fake: fakeOptions, token = fakeTelegramToken(), ...rest } = opts;
  const fake = new FakeTelegram(fakeOptions);
  let boundary: ReturnType<typeof createChatSdkChannel> | undefined;
  const early: unknown[] = [];
  const rig = await textRig({
    ...rest,
    channelId: TELEGRAM_CHANNEL_ID,
    parts: ({ time }) => {
      boundary = createChatSdkChannel({
        platform: 'telegram',
        botToken: token,
        noticeDestination: NOTICES_TO,
        transport: fake.transport,
        timers: time.timers,
        onError: (error) => void early.push(error),
      });
      return boundary.parts;
    },
  });
  await rig.settle();
  return {
    ...rig,
    fake,
    token,
    /** What the adapter itself reported: a poll that failed. The runner's failures are in `errors`. */
    dropped: early,
    status: () => (boundary as NonNullable<typeof boundary>).status(),
    async say(...args: Parameters<FakeTelegram['say']>) {
      const update = await fake.say(...args);
      await rig.settle();
      return update;
    },
  };
}

export type TelegramRig = Awaited<ReturnType<typeof telegramRig>>;
