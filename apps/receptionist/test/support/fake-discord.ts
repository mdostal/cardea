// Fake Discord harness for offline tests (c4-discord-adapter, zero network).
// Drives `channel.discord` through `DiscordTransport` (outbound gateway only).
import type { DiscordRawEvent, DiscordTransport } from '../../src/adapters/channel/chat-sdk/types.js';

/** Constructs a synthetic Discord bot token of valid shape without embedding any real secret. */
export function fakeDiscordBotToken(tag = 'example01'): string {
  const seg1 = Buffer.from(`123456789012345678`).toString('base64url');
  const seg2 = 'G1a2B3';
  const seg3 = `fake_discord_sig_${tag}_0123456789abcdef`.slice(0, 38);
  return `${seg1}.${seg2}.${seg3}`;
}

export interface FakeDiscordPost {
  channelId: string;
  text: string;
  id: string;
}

export interface FakeDiscordOptions {
  botUserId?: string;
  /** Optional error injectors for C4.93 (secrets scan). */
  failConnect?: Error;
  failDeliver?: Error;
  failNotify?: Error;
  noticeDestination?: string;
}

export class FakeDiscordHarness {
  readonly botUserId: string;
  readonly posts: FakeDiscordPost[] = [];
  readonly requestedIntents: string[][] = [];
  connectCount = 0;

  private seq = 0;
  private onEvent?: (event: DiscordRawEvent) => Promise<void>;
  private onClose?: (reason?: string) => void;
  private failConnect?: Error;
  private failDeliver?: Error;
  private failNotify?: Error;
  private noticeDestination?: string;

  constructor(opts: FakeDiscordOptions = {}) {
    this.botUserId = opts.botUserId ?? '100000000000000001';
    this.failConnect = opts.failConnect;
    this.failDeliver = opts.failDeliver;
    this.failNotify = opts.failNotify;
    this.noticeDestination = opts.noticeDestination;
  }

  private nextId(): string {
    this.seq += 1;
    return `90000000000000${String(this.seq).padStart(4, '0')}`;
  }

  readonly transport: DiscordTransport = {
    botUserId: () => this.botUserId,
    connectGateway: async (intents, onEvent, onClose) => {
      this.connectCount += 1;
      this.requestedIntents.push([...intents]);
      if (this.failConnect) throw this.failConnect;
      this.onEvent = onEvent;
      this.onClose = onClose;
    },
    postMessage: async (channelId, text) => {
      if (this.noticeDestination && channelId === this.noticeDestination && this.failNotify) {
        throw this.failNotify;
      }
      if ((!this.noticeDestination || channelId !== this.noticeDestination) && this.failDeliver) {
        throw this.failDeliver;
      }
      const id = this.nextId();
      this.posts.push({ channelId, text, id });
      return { id };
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

  /** Simulates a gateway close (C4.89). */
  closeGateway(reason = 'gateway_closed'): void {
    const close = this.onClose;
    this.onEvent = undefined;
    this.onClose = undefined;
    close?.(reason);
  }

  /** Simulates a person posting a DM or guild/group message over the gateway. */
  async sendMessage(opts: {
    channelId?: string;
    guildId?: string;
    channelType?: 'dm' | 'guild' | 'group_dm';
    userId?: string;
    displayName?: string;
    username?: string;
    text: string;
    id?: string;
    attachments?: number;
    mention?: boolean;
  }): Promise<string> {
    const id = opts.id ?? this.nextId();
    const channelId = opts.channelId ?? '200000000000000001';
    const attachments = opts.attachments
      ? Array.from({ length: opts.attachments }, (_, i) => ({ id: `att-${i}` }))
      : undefined;
    const event: DiscordRawEvent = {
      type: 'MESSAGE_CREATE',
      id,
      channelId,
      ...(opts.guildId ? { guildId: opts.guildId } : {}),
      ...(opts.channelType ? { channelType: opts.channelType } : {}),
      author: {
        id: opts.userId ?? '300000000000000001',
        bot: false,
        ...(opts.displayName ? { displayName: opts.displayName } : {}),
        ...(opts.username ? { username: opts.username } : {}),
      },
      content: opts.text,
      ...(opts.mention !== undefined ? { mentionsBot: opts.mention } : {}),
      ...(attachments ? { attachments } : {}),
    };
    await this.onEvent?.(event);
    return id;
  }

  /** Simulates the bot's own message arriving. */
  async sendOwnMessage(text: string, channelId = '200000000000000001'): Promise<void> {
    await this.onEvent?.({
      type: 'MESSAGE_CREATE',
      id: this.nextId(),
      channelId,
      channelType: 'dm',
      author: { id: this.botUserId, bot: true },
      content: text,
    });
  }

  /** Simulates another bot posting a message. */
  async sendBotMessage(text: string, channelId = '200000000000000001'): Promise<void> {
    await this.onEvent?.({
      type: 'MESSAGE_CREATE',
      id: this.nextId(),
      channelId,
      channelType: 'dm',
      author: { id: '400000000000000009', bot: true },
      content: text,
    });
  }

  /** Simulates a message edit event. */
  async editMessage(
    messageRef: string,
    newText: string,
    channelId = '200000000000000001',
    userId = '300000000000000001',
  ): Promise<void> {
    await this.onEvent?.({
      type: 'MESSAGE_UPDATE',
      id: messageRef,
      channelId,
      channelType: 'dm',
      author: { id: userId, bot: false },
      content: newText,
    });
  }

  /** Simulates a message deletion event. */
  async deleteMessage(messageRef: string, channelId = '200000000000000001'): Promise<void> {
    await this.onEvent?.({
      type: 'MESSAGE_DELETE',
      id: messageRef,
      channelId,
      channelType: 'dm',
    });
  }

  deliveredIn(channelId: string): string[] {
    return this.posts.filter((p) => p.channelId === channelId).map((p) => p.text);
  }
}
