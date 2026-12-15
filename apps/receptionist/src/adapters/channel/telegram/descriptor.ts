// The `channel.telegram` descriptor (c4-telegram-adapter, plan section 4.7): long polling only, so it
// declares no route and needs no public address. All Chat SDK imports stay in `adapters/channel/chat-sdk/`.
import type { DoctorFinding, Scope } from '@cardea/conversation';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runTextChannel } from '../../../channels/text/runner.js';
import type { MessageChannelAdapter } from '../../../contracts/index.js';
import { ensureContactSalt } from '../../../store/contact-salt.js';
import { storeForScopeStorage } from '../../../store/storage.js';
import {
  type ChatSdkTimers,
  createChatSdkChannel,
  TELEGRAM_IDENTITY,
  type TelegramTransport,
} from '../chat-sdk/index.js';
import { TELEGRAM_CHANNEL_ID, TELEGRAM_SECRETS, TelegramSettingsSchema } from './settings.js';
import { TELEGRAM_WIZARD_STEP } from './wizard.js';

export interface TelegramDescriptorOptions {
  /** Injectable fake Bot API for offline tests (no network). */
  transport?: TelegramTransport;
  /** Optional timers override for the polling backoff tests. */
  timers?: ChatSdkTimers;
  reconnectBaseMs?: number;
}

export type TelegramChannelInstance = MessageChannelAdapter & {
  status(): 'running' | 'reconnecting' | 'stopped';
};

export type TelegramChannelDescriptor = Omit<MessageChannelDescriptor<'channel'>, 'create'> & {
  create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<TelegramChannelInstance>;
};

/** Builds the `channel.telegram` adapter descriptor. */
export function telegramChannelDescriptor(opts: TelegramDescriptorOptions = {}): TelegramChannelDescriptor {
  return {
    descriptorVersion: 1,
    id: TELEGRAM_CHANNEL_ID,
    capability: 'channel',
    channelKind: 'message',
    identity: TELEGRAM_IDENTITY,
    title: 'Telegram',
    summary:
      'Answers Telegram direct messages through the same receptionist conversation and delivers operator notices in Telegram.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: TelegramSettingsSchema,
    secrets: [
      {
        name: TELEGRAM_SECRETS.BOT_TOKEN,
        purpose: 'Authenticates the Telegram bot to read direct messages and post replies.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: TELEGRAM_SECRETS.NOTICE_DESTINATION,
        purpose: 'Telegram account number operator notices are sent to (kept in secrets, never in settings).',
        required: false,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [TELEGRAM_WIZARD_STEP],
    async doctor(ctx) {
      const fix = `Run cardea channels connect ${ctx.scopeId} ${TELEGRAM_CHANNEL_ID}.`;
      const findings: DoctorFinding[] = [];
      findings.push(
        (await ctx.hasSecret(TELEGRAM_SECRETS.BOT_TOKEN))
          ? { level: 'ok', message: 'Telegram bot token is set (not checked online by the doctor).' }
          : { level: 'fail', message: `Telegram bot token is not set: ${TELEGRAM_SECRETS.BOT_TOKEN}.`, fix },
      );
      findings.push(
        (await ctx.hasSecret(TELEGRAM_SECRETS.NOTICE_DESTINATION))
          ? {
              level: 'ok',
              message: 'Telegram notice destination is set; notices arrive only after its owner has started the bot.',
            }
          : {
              level: 'warn',
              message: `Telegram notice destination is not set (${TELEGRAM_SECRETS.NOTICE_DESTINATION}); operator notices will not be delivered to Telegram.`,
            },
      );
      return findings;
    },
    async create(scope, settings, context) {
      TelegramSettingsSchema.parse(settings ?? {});
      const botToken = (await scope.secrets.get(TELEGRAM_SECRETS.BOT_TOKEN))?.reveal().trim();
      if (!botToken) {
        throw new Error(`${TELEGRAM_CHANNEL_ID}: missing required secret ${TELEGRAM_SECRETS.BOT_TOKEN}`);
      }
      const noticeDestination = (await scope.secrets.get(TELEGRAM_SECRETS.NOTICE_DESTINATION))?.reveal().trim();
      const boundary = createChatSdkChannel({
        platform: 'telegram',
        botToken,
        ...(noticeDestination ? { noticeDestination } : {}),
        ...(opts.transport ? { transport: opts.transport } : {}),
        ...(opts.timers ? { timers: opts.timers } : {}),
        ...(opts.reconnectBaseMs !== undefined ? { reconnectBaseMs: opts.reconnectBaseMs } : {}),
        ...(context?.onError ? { onError: context.onError } : {}),
      });
      const store = scope.storage !== undefined ? storeForScopeStorage(scope.storage) : undefined;
      const channel = runTextChannel(
        boundary.parts,
        context ?? {
          salt: store !== undefined ? await ensureContactSalt(store) : scope.id,
          audience: () => 'operator_only' as const,
          clock: { now: () => Date.now() },
        },
      );
      return Object.assign(channel, { status: () => boundary.status() });
    },
  };
}
