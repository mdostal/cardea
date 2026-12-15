// The `channel.discord` descriptor (c4-discord-adapter, plan section 4.7):
// - Outbound gateway only: no public address and no HTTP route bound.
// - All Chat SDK imports stay inside `adapters/channel/chat-sdk/`.
import type { DoctorFinding, Scope } from '@cardea/conversation';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runTextChannel } from '../../../channels/text/runner.js';
import type { MessageChannelAdapter } from '../../../contracts/index.js';
import { ensureContactSalt } from '../../../store/contact-salt.js';
import { storeForScopeStorage } from '../../../store/storage.js';
import {
  type ChatSdkTimers,
  createChatSdkChannel,
  DISCORD_IDENTITY,
  type DiscordTransport,
} from '../chat-sdk/index.js';
import { DISCORD_CHANNEL_ID, DISCORD_SECRETS, DiscordSettingsSchema } from './settings.js';
import { DISCORD_WIZARD_STEP } from './wizard.js';

export interface DiscordDescriptorOptions {
  /** Injectable fake transport for offline tests (no network). */
  transport?: DiscordTransport;
  /** Optional timers override for reconnect backoff tests. */
  timers?: ChatSdkTimers;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export type DiscordChannelInstance = MessageChannelAdapter & {
  status(): 'running' | 'reconnecting' | 'stopped';
};

export type DiscordChannelDescriptor = Omit<MessageChannelDescriptor<'channel'>, 'create'> & {
  create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<DiscordChannelInstance>;
};

/** Builds the `channel.discord` adapter descriptor. */
export function discordChannelDescriptor(opts: DiscordDescriptorOptions = {}): DiscordChannelDescriptor {
  return {
    descriptorVersion: 1,
    id: DISCORD_CHANNEL_ID,
    capability: 'channel',
    channelKind: 'message',
    identity: DISCORD_IDENTITY,
    title: 'Discord',
    summary:
      'Answers Discord direct messages through the same receptionist conversation and delivers operator notices in Discord.',
    firstParty: false,
    routes: [],
    settingsVersion: 1,
    settingsSchema: DiscordSettingsSchema,
    secrets: [
      {
        name: DISCORD_SECRETS.BOT_TOKEN,
        purpose: 'Authenticates the Discord bot over the outbound gateway to read direct messages and post replies.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: DISCORD_SECRETS.NOTICE_DESTINATION,
        purpose: 'The account or channel number operator notices are sent to (kept in secrets, never in settings).',
        required: false,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [DISCORD_WIZARD_STEP],
    async doctor(ctx) {
      const findings: DoctorFinding[] = [];
      if (await ctx.hasSecret(DISCORD_SECRETS.BOT_TOKEN)) {
        findings.push({
          level: 'ok',
          message: 'Discord bot token is set (not checked online by the doctor).',
        });
      } else {
        findings.push({
          level: 'fail',
          message: `Discord bot token is not set: ${DISCORD_SECRETS.BOT_TOKEN}.`,
          fix: `Run cardea channels connect ${ctx.scopeId} ${DISCORD_CHANNEL_ID}.`,
        });
      }

      if (await ctx.hasSecret(DISCORD_SECRETS.NOTICE_DESTINATION)) {
        findings.push({
          level: 'ok',
          message: 'Discord notice destination is set in secrets.',
        });
      } else {
        findings.push({
          level: 'warn',
          message: `Discord notice destination is not set (${DISCORD_SECRETS.NOTICE_DESTINATION}); operator notices will not be delivered to Discord.`,
        });
      }
      return findings;
    },
    async create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<DiscordChannelInstance> {
      DiscordSettingsSchema.parse(settings ?? {});
      const botToken = (await scope.secrets.get(DISCORD_SECRETS.BOT_TOKEN))?.reveal();
      if (!botToken) {
        throw new Error(`${DISCORD_CHANNEL_ID}: missing required secret ${DISCORD_SECRETS.BOT_TOKEN}`);
      }
      const noticeDestination = (await scope.secrets.get(DISCORD_SECRETS.NOTICE_DESTINATION))?.reveal();

      const boundary = createChatSdkChannel({
        platform: 'discord',
        botToken,
        ...(noticeDestination ? { noticeDestination } : {}),
        ...(opts.transport ? { transport: opts.transport } : {}),
        ...(context?.clock ? { clock: context.clock } : {}),
        ...(opts.timers ? { timers: opts.timers } : {}),
        ...(opts.reconnectBaseMs !== undefined ? { reconnectBaseMs: opts.reconnectBaseMs } : {}),
        ...(opts.reconnectMaxMs !== undefined ? { reconnectMaxMs: opts.reconnectMaxMs } : {}),
        ...(context?.onError ? { onError: context.onError } : {}),
      });

      const store = scope.storage !== undefined ? storeForScopeStorage(scope.storage) : undefined;
      const runnerDeps = context ?? {
        salt: store !== undefined ? await ensureContactSalt(store) : scope.id,
        audience: () => 'operator_only' as const,
        clock: { now: () => Date.now() },
      };

      const channel = runTextChannel(boundary.parts, runnerDeps);
      return Object.assign(channel, {
        status: () => boundary.status(),
      });
    },
  };
}
