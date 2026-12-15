// The `channel.slack` descriptor (c4-slack-adapter, plan section 4.7):
// - Socket mode by default (outbound, no public address, no route bound).
// - Webhook mode binds one POST route under `/hooks/<routeId>/events` with rawBody: true.
// - All Chat SDK imports stay inside `adapters/channel/chat-sdk/`.
import type { DoctorFinding, RouteTemplate, Scope } from '@cardea/conversation';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runTextChannel } from '../../../channels/text/runner.js';
import type { MessageChannelAdapter, RoutedAdapterInstance } from '../../../contracts/index.js';
import { ensureContactSalt } from '../../../store/contact-salt.js';
import { storeForScopeStorage } from '../../../store/storage.js';
import { type ChatSdkTimers, createChatSdkChannel, SLACK_IDENTITY, type SlackTransport } from '../chat-sdk/index.js';
import { SLACK_CHANNEL_ID, SLACK_SECRETS, SlackSettingsSchema } from './settings.js';
import { SLACK_WIZARD_STEP } from './wizard.js';

/** The one HTTP webhook route template, used only in webhook mode. */
export const SLACK_WEBHOOK_ROUTES: readonly RouteTemplate[] = Object.freeze([
  { kind: 'http', method: 'POST', pathSuffix: 'events', rawBody: true },
] as const);

/** Returns the route templates for a given Slack connection mode. */
export function slackRoutesForMode(mode: 'socket' | 'webhook'): readonly RouteTemplate[] {
  return mode === 'webhook' ? SLACK_WEBHOOK_ROUTES : [];
}

export interface SlackDescriptorOptions {
  /** Injectable fake transport for offline tests (no network). */
  transport?: SlackTransport;
  /** Optional timers override for reconnect backoff tests. */
  timers?: ChatSdkTimers;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export type SlackChannelInstance = MessageChannelAdapter &
  Partial<RoutedAdapterInstance> & {
    status(): 'running' | 'reconnecting' | 'stopped';
  };

export type SlackChannelDescriptor = Omit<MessageChannelDescriptor<'channel'>, 'create'> & {
  create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<SlackChannelInstance>;
};

/** Builds the `channel.slack` adapter descriptor. */
export function slackChannelDescriptor(opts: SlackDescriptorOptions = {}): SlackChannelDescriptor {
  return {
    descriptorVersion: 1,
    id: SLACK_CHANNEL_ID,
    capability: 'channel',
    channelKind: 'message',
    identity: SLACK_IDENTITY,
    title: 'Slack',
    summary:
      'Answers Slack direct messages through the same receptionist conversation and delivers operator notices in Slack.',
    firstParty: false,
    routes: SLACK_WEBHOOK_ROUTES,
    settingsVersion: 1,
    settingsSchema: SlackSettingsSchema,
    secrets: [
      {
        name: SLACK_SECRETS.BOT_TOKEN,
        purpose: 'Authenticates the Slack bot to read direct messages and post replies.',
        required: true,
        receptionistOnly: true,
      },
      {
        name: SLACK_SECRETS.APP_TOKEN,
        purpose: 'Opens the outbound Socket Mode connection (required in socket mode).',
        required: false,
        receptionistOnly: true,
      },
      {
        name: SLACK_SECRETS.SIGNING_SECRET,
        purpose: 'Verifies Slack webhook signatures over raw request bytes (required in webhook mode).',
        required: false,
        receptionistOnly: true,
      },
      {
        name: SLACK_SECRETS.NOTICE_DESTINATION,
        purpose: 'Slack channel or DM id where operator notices are sent (kept in secrets, never in settings).',
        required: false,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [SLACK_WIZARD_STEP],
    async doctor(ctx) {
      const findings: DoctorFinding[] = [];
      const hasBot = await ctx.hasSecret(SLACK_SECRETS.BOT_TOKEN);
      if (hasBot) {
        findings.push({
          level: 'ok',
          message: 'Slack bot token is set (not checked online by the doctor).',
        });
      } else {
        findings.push({
          level: 'fail',
          message: `Slack bot token is not set: ${SLACK_SECRETS.BOT_TOKEN}.`,
          fix: `Run cardea channels connect ${ctx.scopeId} ${SLACK_CHANNEL_ID}.`,
        });
      }

      const mode = (ctx as { settings?: { mode?: string } }).settings?.mode === 'webhook' ? 'webhook' : 'socket';
      if (mode === 'socket') {
        if (await ctx.hasSecret(SLACK_SECRETS.APP_TOKEN)) {
          findings.push({
            level: 'ok',
            message: 'Slack app-level token is set for socket mode (not checked online).',
          });
        } else {
          findings.push({
            level: 'fail',
            message: `Slack app-level token is not set: ${SLACK_SECRETS.APP_TOKEN} (required for socket mode).`,
            fix: `Run cardea channels connect ${ctx.scopeId} ${SLACK_CHANNEL_ID}.`,
          });
        }
      } else {
        if (await ctx.hasSecret(SLACK_SECRETS.SIGNING_SECRET)) {
          findings.push({
            level: 'ok',
            message: 'Slack signing secret is set for webhook mode (not checked online).',
          });
        } else {
          findings.push({
            level: 'fail',
            message: `Slack signing secret is not set: ${SLACK_SECRETS.SIGNING_SECRET} (required for webhook mode).`,
            fix: `Run cardea channels connect ${ctx.scopeId} ${SLACK_CHANNEL_ID}.`,
          });
        }
      }

      if (await ctx.hasSecret(SLACK_SECRETS.NOTICE_DESTINATION)) {
        findings.push({
          level: 'ok',
          message: 'Slack notice destination is set in secrets.',
        });
      } else {
        findings.push({
          level: 'warn',
          message: `Slack notice destination is not set (${SLACK_SECRETS.NOTICE_DESTINATION}); operator notices will not be delivered to Slack.`,
        });
      }
      return findings;
    },
    async create(scope: Scope, settings: unknown, context?: ChannelContext): Promise<SlackChannelInstance> {
      const parsed = SlackSettingsSchema.parse(settings ?? {});
      const botToken = (await scope.secrets.get(SLACK_SECRETS.BOT_TOKEN))?.reveal();
      if (!botToken) {
        throw new Error(`${SLACK_CHANNEL_ID}: missing required secret ${SLACK_SECRETS.BOT_TOKEN}`);
      }
      const appToken = (await scope.secrets.get(SLACK_SECRETS.APP_TOKEN))?.reveal();
      if (parsed.mode === 'socket' && !appToken) {
        throw new Error(`${SLACK_CHANNEL_ID}: socket mode requires secret ${SLACK_SECRETS.APP_TOKEN}`);
      }
      const signingSecret = (await scope.secrets.get(SLACK_SECRETS.SIGNING_SECRET))?.reveal();
      if (parsed.mode === 'webhook' && !signingSecret) {
        throw new Error(`${SLACK_CHANNEL_ID}: webhook mode requires secret ${SLACK_SECRETS.SIGNING_SECRET}`);
      }
      const noticeDestination = (await scope.secrets.get(SLACK_SECRETS.NOTICE_DESTINATION))?.reveal();

      const boundary = createChatSdkChannel({
        platform: 'slack',
        mode: parsed.mode,
        botToken,
        ...(appToken ? { appToken } : {}),
        ...(signingSecret ? { signingSecret } : {}),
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
        ...(boundary.routeHandlers ? { routeHandlers: boundary.routeHandlers } : {}),
        status: () => boundary.status(),
      });
    },
  };
}
