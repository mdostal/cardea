// Slack's own side of the transport (c4-slack-adapter): the socket the events arrive on and the call
// that posts a reply. It stands behind the same `SlackTransport` the tests fake, so the loop that
// connects, reports and reconnects is one, whatever is below it.
//
// The socket is Slack's client, the one the SDK uses, without its own reconnecting: that one ends in a
// promise nobody holds, so a refused reconnect (a revoked token, say) would stop the whole process.
import { createSlackAdapter } from '@chat-adapter/slack';
import { SocketModeClient } from '@slack/socket-mode';
import type { SlackRawEvent, SlackTransport } from './types.js';

const NOOP_LOGGER = {
  child: () => NOOP_LOGGER,
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  setLevel: () => {},
  setName: () => {},
  getLevel: () => 'error',
};
type SocketLogger = NonNullable<ConstructorParameters<typeof SocketModeClient>[0]>['logger'];

/** A question that fails is asked twice more and given up within seconds, not retried for half an hour. */
const ASK_RETRIES = { retries: 2, minTimeout: 500, maxTimeout: 2_000 };
/** What posts is never repeated by the client: with the answer lost, nobody knows whether the post was taken. */
const NO_RETRIES = { retries: 0 };
const CALL_TIMEOUT_MS = 30_000;
/** A post refused for its rate was surely not taken: it goes again after the wait Slack names, if that is short. */
const SEND_ATTEMPTS = 3;
const MAX_RATE_WAIT_SECONDS = 30;

export interface SlackConnectionConfig {
  readonly botToken: string;
  readonly appToken?: string;
  /** Where the Web API is; Slack's own address when absent. */
  readonly apiUrl?: string;
}

/** Reads as no error code of Slack's, so `deliveryError` takes it for an end nobody knows. */
const NOT_SLACK = 'The answer was not one of Slack.';
/**
 * Slack's client reports any body that is not JSON as a refusal with that body as the error, and nothing tells the two
 * apart afterwards. So a post's answer is looked at before the client does.
 */
const onlySlacksAnswers: Pick<WebClientOptions, 'requestInterceptor'> = {
  requestInterceptor(config) {
    config.transformResponse = [
      ...[config.transformResponse ?? []].flat(),
      (body: unknown) =>
        typeof body === 'object' && body !== null && 'ok' in body && typeof body.ok === 'boolean' ? body : NOT_SLACK,
    ];
    return config;
  },
};

/** Slack reads `<...>` in a text as a link or a mention, so the three characters it names are escaped. */
const asPlainText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function createSlackConnection(config: SlackConnectionConfig): SlackTransport {
  const apiUrl = config.apiUrl ?? 'https://slack.com/api/';
  const clientWith = (
    options: Pick<WebClientOptions, 'retryConfig' | 'rejectRateLimitedCalls' | 'requestInterceptor'>,
  ) =>
    createSlackAdapter({
      // Calls only: the events come over the socket below, or the route Cardea verifies itself.
      mode: 'webhook',
      webhookVerifier: () => false,
      botToken: config.botToken,
      apiUrl,
      webClientOptions: { ...options, timeout: CALL_TIMEOUT_MS },
      logger: NOOP_LOGGER,
    }).webClient;
  /** Asks, and opens a conversation, which is the same one however often it is opened. */
  const asking = clientWith({ retryConfig: ASK_RETRIES });
  const posting = clientWith({ retryConfig: NO_RETRIES, rejectRateLimitedCalls: true, ...onlySlacksAnswers });
  let socket: SocketModeClient | undefined;

  const close = (client: SocketModeClient) => {
    if (socket === client) socket = undefined;
    // Not waited for: the closing handshake is the other side's to answer.
    void client.disconnect().catch(() => {});
  };

  return {
    async connectSocket(onEvent, onClose, signal) {
      const client = new SocketModeClient({
        appToken: config.appToken ?? '',
        autoReconnectEnabled: false,
        logger: NOOP_LOGGER as unknown as SocketLogger,
        clientOptions: { slackApiUrl: apiUrl, retryConfig: { retries: 0 }, timeout: CALL_TIMEOUT_MS },
      });
      client.on('slack_event', ({ ack, body, type }: SlackEnvelope) => {
        if (type !== 'events_api' || signal.aborted) return;
        // Taken before it is answered: Slack sends an event again after three seconds without a yes.
        void ack()
          .catch(() => {})
          .then(() => onEvent(body))
          .catch(() => {});
      });
      socket = client;
      try {
        await client.start();
      } catch (error) {
        throw error ?? new Error('Slack closed the connection before it was ready.');
      }
      client.on('disconnected', () => onClose());
      if (signal.aborted) return close(client);
      signal.addEventListener('abort', () => close(client), { once: true });
    },

    async postMessage(channel, text, threadTs) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          const sent = await posting.chat.postMessage({
            channel,
            text: asPlainText(text),
            mrkdwn: false,
            unfurl_links: false,
            unfurl_media: false,
            ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
          });
          return { ts: String(sent.ts) };
        } catch (error) {
          const wait = rateWait(error);
          if (wait === undefined || wait > MAX_RATE_WAIT_SECONDS || attempt >= SEND_ATTEMPTS) throw error;
          await new Promise((resolve) => setTimeout(resolve, wait * 1_000));
        }
      }
    },

    async openDm(userId) {
      const opened = await asking.conversations.open({ users: userId, return_im: true });
      const id = opened.channel?.id;
      if (typeof id !== 'string') throw new Error('Slack did not open a direct message.');
      return { channel: id };
    },

    async conversationInfo(channel) {
      // A direct message names its other person in `user`, which the client's type leaves out.
      const found = (await asking.conversations.info({ channel })).channel as
        | (NonNullable<Awaited<ReturnType<typeof asking.conversations.info>>['channel']> & { user?: unknown })
        | undefined;
      return {
        isIm: found?.is_im === true,
        isMpim: found?.is_mpim === true,
        isChannel: found?.is_channel === true || found?.is_group === true,
        ...(typeof found?.user === 'string' ? { user: found.user } : {}),
      };
    },

    async disconnect() {
      if (socket !== undefined) close(socket);
    },
  };
}

/** The seconds a refusal for rate asks to wait, or undefined for any other error. */
function rateWait(error: unknown): number | undefined {
  const { code, retryAfter } = (error ?? {}) as { code?: unknown; retryAfter?: unknown };
  return code === 'slack_webapi_rate_limited_error' && typeof retryAfter === 'number' ? retryAfter : undefined;
}

type WebClientOptions = NonNullable<NonNullable<Parameters<typeof createSlackAdapter>[0]>['webClientOptions']>;

interface SlackEnvelope {
  ack: () => Promise<void>;
  body: SlackRawEvent;
  type: string;
}
