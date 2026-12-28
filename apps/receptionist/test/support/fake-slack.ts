// Fake Slack harness for offline tests (c4-slack-adapter, zero network).
// Drives `channel.slack` through `SlackTransport` (socket mode) and signed webhook requests.
import type { SlackRawEvent, SlackTransport } from '../../src/adapters/channel/chat-sdk/types.js';
import { signSlackPayload } from '../../src/adapters/channel/slack/signature.js';
import type { PublicRequest } from '../../src/contracts/index.js';

/** Constructs a synthetic Slack bot token without embedding a literal token prefix in git. */
export const fakeBotToken = (suffix = 'example-bot-token'): string => ['xoxb', suffix].join('-');
/** Constructs a synthetic Slack app-level token without embedding a literal token prefix in git. */
export const fakeAppToken = (suffix = 'example-app-token'): string => ['xapp', '1', suffix].join('-');

export interface FakeSlackPost {
  channel: string;
  text: string;
  threadTs?: string;
  ts: string;
}

export interface FakeSlackOptions {
  teamId?: string;
  botUserId?: string;
  /** Optional error injectors for C4.42 (secrets scan). */
  failConnect?: Error;
  failDeliver?: Error;
  failNotify?: Error;
  noticeDestination?: string;
}

export class FakeSlackHarness {
  readonly teamId: string;
  readonly botUserId: string;
  readonly posts: FakeSlackPost[] = [];
  connectCount = 0;

  private seq = 0;
  private onEvent?: (envelope: SlackRawEvent) => Promise<void>;
  private onClose?: (reason?: string) => void;
  private failConnect?: Error;
  private failDeliver?: Error;
  private failNotify?: Error;
  private noticeDestination?: string;

  constructor(opts: FakeSlackOptions = {}) {
    this.teamId = opts.teamId ?? 'T0EXAMPLE';
    this.botUserId = opts.botUserId ?? 'U0BOTSELF';
    this.failConnect = opts.failConnect;
    this.failDeliver = opts.failDeliver;
    this.failNotify = opts.failNotify;
    this.noticeDestination = opts.noticeDestination;
  }

  private nextTs(): string {
    this.seq += 1;
    return `1700000000.${String(this.seq).padStart(6, '0')}`;
  }

  readonly transport: SlackTransport = {
    botUserId: () => this.botUserId,
    teamId: () => this.teamId,
    connectSocket: async (onEvent, onClose) => {
      this.connectCount += 1;
      if (this.failConnect) throw this.failConnect;
      this.onEvent = onEvent;
      this.onClose = onClose;
    },
    postMessage: async (channel, text, threadTs) => {
      if (this.noticeDestination && channel === this.noticeDestination && this.failNotify) {
        throw this.failNotify;
      }
      if ((!this.noticeDestination || channel !== this.noticeDestination) && this.failDeliver) {
        throw this.failDeliver;
      }
      const ts = this.nextTs();
      this.posts.push({ channel, text, ...(threadTs ? { threadTs } : {}), ts });
      return { ts };
    },
    disconnect: async () => {
      this.onEvent = undefined;
      this.onClose = undefined;
    },
  };

  /** Refuses the next connections with this error, or accepts them again. */
  refuse(error?: Error): void {
    this.failConnect = error;
  }

  /** Simulates a socket drop (C4.44). */
  dropSocket(reason = 'connection_reset'): void {
    const close = this.onClose;
    this.onEvent = undefined;
    this.onClose = undefined;
    close?.(reason);
  }

  /** Simulates a person posting a DM or shared-channel message over socket mode. */
  async sendMessage(opts: {
    channel?: string;
    channelType?: 'im' | 'channel';
    user?: string;
    text: string;
    eventId?: string;
    attachments?: number;
    mention?: boolean;
  }): Promise<string> {
    const ts = this.nextTs();
    const channel = opts.channel ?? 'D0EXAMPLE1';
    const channelType = opts.channelType ?? (channel.startsWith('D') ? 'im' : 'channel');
    const files = opts.attachments ? Array.from({ length: opts.attachments }, (_, i) => ({ id: `F${i}` })) : undefined;
    const envelope: SlackRawEvent = {
      event_id: opts.eventId ?? `Ev${this.seq}`,
      team_id: this.teamId,
      event: {
        type: opts.mention && channelType !== 'im' ? 'app_mention' : 'message',
        channel,
        channel_type: channelType,
        user: opts.user ?? 'U0PERSON1',
        text: opts.text,
        ts,
        ...(files ? { files } : {}),
      },
    };
    await this.onEvent?.(envelope);
    return ts;
  }

  /** Simulates the bot's own message arriving. */
  async sendOwnMessage(text: string, channel = 'D0EXAMPLE1'): Promise<void> {
    const ts = this.nextTs();
    await this.onEvent?.({
      event_id: `Ev${this.seq}`,
      team_id: this.teamId,
      event: { type: 'message', channel, channel_type: 'im', user: this.botUserId, text, ts },
    });
  }

  /** Simulates another app/bot posting a message. */
  async sendBotMessage(text: string, channel = 'D0EXAMPLE1'): Promise<void> {
    const ts = this.nextTs();
    await this.onEvent?.({
      event_id: `Ev${this.seq}`,
      team_id: this.teamId,
      event: {
        type: 'message',
        subtype: 'bot_message',
        channel,
        channel_type: 'im',
        bot_id: 'B0OTHERAPP',
        app_id: 'A0OTHERAPP',
        text,
        ts,
      },
    });
  }

  /** Simulates a message edit event. */
  async editMessage(messageRef: string, newText: string, channel = 'D0EXAMPLE1', user = 'U0PERSON1'): Promise<void> {
    await this.onEvent?.({
      event_id: `Ev${this.nextTs()}`,
      team_id: this.teamId,
      event: {
        type: 'message',
        subtype: 'message_changed',
        channel,
        channel_type: 'im',
        ts: this.nextTs(),
        message: { user, text: newText, ts: messageRef },
      },
    });
  }

  /** Simulates a message deletion event. */
  async deleteMessage(messageRef: string, channel = 'D0EXAMPLE1'): Promise<void> {
    await this.onEvent?.({
      event_id: `Ev${this.nextTs()}`,
      team_id: this.teamId,
      event: {
        type: 'message',
        subtype: 'message_deleted',
        channel,
        channel_type: 'im',
        deleted_ts: messageRef,
        ts: this.nextTs(),
      },
    });
  }

  /** Builds a signed Slack webhook `PublicRequest`. */
  signedWebhookRequest(
    payload: Record<string, unknown>,
    signingSecret: string,
    timestampSeconds: number,
    overrideSignature?: string,
  ): PublicRequest {
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
    const ts = String(timestampSeconds);
    const sig = overrideSignature ?? signSlackPayload(signingSecret, ts, rawBody);
    return {
      method: 'POST',
      routeId: 'rt-slack-test',
      pathSuffix: 'events',
      path: '/hooks/rt-slack-test/events',
      query: '',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': ts,
        'x-slack-signature': sig,
      },
      rawBody,
    };
  }

  deliveredIn(channel: string): string[] {
    return this.posts.filter((p) => p.channel === channel).map((p) => p.text);
  }
}
