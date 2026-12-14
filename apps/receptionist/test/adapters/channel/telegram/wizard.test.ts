// C4.85: `channels connect` at a terminal prints how to make the bot, asks for the token masked, and
// refuses one of the wrong shape before anything is stored; the doctor reports what is missing offline.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { telegramChannelDescriptor } from '../../../../src/adapters/channel/telegram/descriptor.js';
import { TELEGRAM_SECRETS } from '../../../../src/adapters/channel/telegram/settings.js';
import { TELEGRAM_WIZARD_STEP } from '../../../../src/adapters/channel/telegram/wizard.js';
import type { TerminalSecretField } from '../../../../src/operations/types.js';
import { channelsHome } from '../../../channels/harness.js';
import { fakeTelegramToken } from '../../../support/fake-telegram.js';

const ID = 'channel.telegram';
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await close?.();
  close = undefined;
});

describe('channel.telegram wizard and doctor', () => {
  it('the wizard obtains the token', async () => {
    // No platform: a channel that starts here finds nothing to talk to, and no call may carry the token out.
    const fetched = vi.fn(async () => {
      throw new Error('offline');
    });
    vi.stubGlobal('fetch', fetched);
    const h = await channelsHome();
    close = h.close;
    const connect = async (typed: Record<string, string>) => {
      const asked: TerminalSecretField[] = [];
      const result = await h.run(['channels', 'connect', 'studio', ID], {
        ...h.person,
        askSecret: async (field) => {
          asked.push(field);
          const value = typed[field.name];
          return value === undefined ? undefined : Secret.of(value);
        },
      });
      return { ...result, asked: asked.map((field) => field.name) };
    };

    // A token cut short, a username where the number belongs: refused, and nothing is stored or started.
    const token = fakeTelegramToken();
    for (const [typed, problem] of [
      [{ BOT_TOKEN: token.slice(0, 20) }, 'The bot token must be'],
      [{ BOT_TOKEN: token, NOTICE_DESTINATION: '@example_person' }, 'account number, not a username'],
    ] as const) {
      const refused = await connect(typed);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(problem);
      expect(refused.err).toContain('Nothing changed.');
      expect(refused.out + refused.err).not.toContain(typed.BOT_TOKEN);
      expect(await h.secret(ID)).toBeUndefined();
      expect((await h.channelsDoc()) ?? []).toEqual([]);
    }

    const connected = await connect({ BOT_TOKEN: token, NOTICE_DESTINATION: '7000099' });
    expect(connected.err).toBe('');
    expect(connected.code).toBe(0);
    // The steps come first, then the two values, through the masked prompt only.
    expect(connected.out).toContain('@BotFather');
    expect(connected.out).toContain('/newbot');
    expect(connected.out).toContain('press Start');
    expect(connected.asked).toEqual([TELEGRAM_SECRETS.BOT_TOKEN, TELEGRAM_SECRETS.NOTICE_DESTINATION]);
    expect(TELEGRAM_WIZARD_STEP.fields.map((field) => field.kind)).toEqual(['secret', 'secret']);
    expect(connected.out).not.toContain(token);
    expect(connected.out).not.toContain('7000099');
    expect(await h.secret(ID)).toBe(token);
    expect(await h.secret(ID, TELEGRAM_SECRETS.NOTICE_DESTINATION)).toBe('7000099');
    expect(await h.channelsDoc()).toEqual([{ id: ID, settings: {}, audience: 'operator_only' }]);

    // The doctor: offline, whatever is set.
    fetched.mockClear();
    const doctor = (has: boolean) =>
      telegramChannelDescriptor().doctor?.({
        scopeId: 'studio',
        displayName: 'Studio',
        dir: h.home,
        env: () => undefined,
        hasSecret: async () => has,
      });
    const missing = (await doctor(false)) ?? [];
    expect(missing.map((finding) => finding.level)).toEqual(['fail', 'warn']);
    expect(missing[0]).toMatchObject({ fix: `Run cardea channels connect studio ${ID}.` });
    expect(missing[0]?.message).toContain(TELEGRAM_SECRETS.BOT_TOKEN);
    expect(((await doctor(true)) ?? []).map((finding) => finding.level)).toEqual(['ok', 'ok']);
    expect(fetched).not.toHaveBeenCalled();
  });
});
