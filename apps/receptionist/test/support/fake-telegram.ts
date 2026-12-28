// A fake Bot API for offline tests (c4-telegram-adapter, zero network). It answers the calls the
// SDK's own polling loop and Cardea's client make, so everything above the HTTP request runs as it
// does against the platform. Accounts, names and tokens are invented.
import type {
  TelegramRawMessage,
  TelegramRawUpdate,
  TelegramRawUser,
  TelegramTransport,
} from '../../src/adapters/channel/chat-sdk/types.js';

/** A token of the right shape, put together here so that none stands in the repository. */
export const fakeTelegramToken = (secret = 'example-bot-secret-not-a-real-token'): string =>
  ['8000001', secret].join(':');

export const FAKE_BOT = { id: 8_000_001, is_bot: true, first_name: 'Example Desk', username: 'example_desk_bot' };

export interface TelegramCall {
  readonly method: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface FakeTelegramOptions {
  /** Makes one method fail every time, with this error. */
  fail?: Readonly<Record<string, Error>>;
}

type Person = Partial<TelegramRawUser> & { id: number };

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export class FakeTelegram {
  readonly calls: TelegramCall[] = [];
  /** The waits the adapter asked of `getUpdates`, in order. */
  readonly polls: number[] = [];
  readonly #fail: Record<string, Error>;
  readonly #queue: TelegramRawUpdate[] = [];
  #again: TelegramRawUpdate[] = [];
  #confirmed = 0;
  #updateId = 500;
  #messageId = 0;
  #drops = 0;
  #wake: (() => void) | undefined;
  #hangUp: ((error: Error) => void) | undefined;

  constructor(opts: FakeTelegramOptions = {}) {
    this.#fail = { ...opts.fail };
  }

  /** Refuses every call with this error, or answers again. */
  refuse(error?: Error): void {
    for (const method of ['getMe', 'deleteWebhook', 'getUpdates']) {
      if (error === undefined) delete this.#fail[method];
      else this.#fail[method] = error;
    }
  }

  readonly transport: TelegramTransport = {
    call: async (method, payload, signal) => {
      this.calls.push({ method, payload: structuredClone(payload) });
      const failure = this.#fail[method];
      if (failure !== undefined) throw failure;
      if (method === 'getMe') return FAKE_BOT;
      if (method === 'getUpdates') return this.#getUpdates(payload, signal);
      if (method === 'sendMessage') return { message_id: ++this.#messageId, text: payload.text };
      return true;
    },
  };

  async #getUpdates(payload: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<TelegramRawUpdate[]> {
    if (this.#drops > 0) {
      this.#drops -= 1;
      throw new Error('connection reset');
    }
    const offset = Number(payload.offset ?? 0);
    const wait = Number(payload.timeout ?? 0);
    this.#confirmed = Math.max(this.#confirmed, offset);
    this.polls.push(wait);
    for (;;) {
      if (signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
      const batch = [...this.#again.splice(0), ...this.#queue.filter((update) => update.update_id >= offset)];
      if (batch.length > 0 || wait === 0) return batch;
      await new Promise<void>((resolve, reject) => {
        this.#wake = resolve;
        this.#hangUp = reject;
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    }
  }

  /** Fails the open poll and the `times - 1` that follow it. */
  drop(times = 1): void {
    this.#drops = times - 1;
    this.#hangUp?.(new Error('connection reset'));
  }

  /** Delivers an update and waits until the adapter asks for the ones after it, or has stopped asking. */
  async update(fields: Omit<TelegramRawUpdate, 'update_id'>): Promise<TelegramRawUpdate> {
    const update = { update_id: ++this.#updateId, ...fields };
    this.#queue.push(update);
    this.#wake?.();
    for (let i = 0; i < 200 && this.#confirmed <= update.update_id; i += 1) await tick();
    return update;
  }

  /** The platform sends an update it has sent before. */
  async redeliver(update: TelegramRawUpdate): Promise<void> {
    this.#again.push(update);
    this.#wake?.();
    for (let i = 0; i < 50; i += 1) await tick();
  }

  #message(from: Person, fields: Partial<TelegramRawMessage>): TelegramRawMessage {
    return {
      message_id: ++this.#messageId,
      from: { is_bot: false, first_name: 'Example Person', ...from },
      chat: { id: from.id, type: 'private' },
      ...fields,
    };
  }

  /** A person writes to the bot: in their direct message unless `fields` names another chat. */
  async say(from: Person, text: string, fields: Partial<TelegramRawMessage> = {}): Promise<TelegramRawUpdate> {
    return this.update({ message: this.#message(from, { text, ...fields }) });
  }

  /**
   * A person sends files; more than one is an album, which is one message each. The SDK waits a second
   * of real time for the rest of an album, so this returns before an album was taken.
   */
  async files(from: Person, caption: string, count: number): Promise<string> {
    const group = count > 1 ? { media_group_id: `album-${this.#messageId}` } : {};
    const messages = Array.from({ length: count }, (_, i) =>
      this.#message(from, {
        ...group,
        ...(i === 0 ? { caption } : {}),
        ...({ document: { file_id: `file-${i}`, file_name: 'example.pdf' } } as object),
      }),
    );
    const updates = messages.map((message) => ({ update_id: ++this.#updateId, message }));
    this.#queue.push(...updates);
    this.#wake?.();
    for (let i = 0; i < 200 && count === 1 && this.#confirmed <= this.#updateId; i += 1) await tick();
    return String(messages[0]?.message_id);
  }

  async edit(from: Person, messageRef: string, text: string): Promise<void> {
    await this.update({ edited_message: { ...this.#message(from, { text }), message_id: Number(messageRef) } });
  }

  /** What was posted, in one chat or in all. */
  delivered(chat?: number | string): string[] {
    return this.calls
      .filter(
        ({ method, payload }) => method === 'sendMessage' && (chat === undefined || payload.chat_id === `${chat}`),
      )
      .map(({ payload }) => String(payload.text));
  }
}
