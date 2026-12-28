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

/** A call that fails is tried twice more and given up within seconds, not retried for half an hour. */
const CALL_RETRIES = { retries: 2, minTimeout: 500, maxTimeout: 2_000 };
const CALL_TIMEOUT_MS = 30_000;

export interface SlackConnectionConfig {
  readonly botToken: string;
  readonly appToken?: string;
  /** Where the Web API is; Slack's own address when absent. */
  readonly apiUrl?: string;
}

/** Slack reads `<...>` in a text as a link or a mention, so the three characters it names are escaped. */
const asPlainText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function createSlackConnection(config: SlackConnectionConfig): SlackTransport {
  const apiUrl = config.apiUrl ?? 'https://slack.com/api/';
  const { webClient } = createSlackAdapter({
    // Posting only: the events come over the socket below, or the route Cardea verifies itself.
    mode: 'webhook',
    webhookVerifier: () => false,
    botToken: config.botToken,
    apiUrl,
    webClientOptions: { retryConfig: CALL_RETRIES, timeout: CALL_TIMEOUT_MS },
    logger: NOOP_LOGGER,
  });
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
      const sent = await webClient.chat.postMessage({
        channel,
        text: asPlainText(text),
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
        ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
      });
      return { ts: String(sent.ts) };
    },

    async openDm(userId) {
      const opened = await webClient.conversations.open({ users: userId, return_im: true });
      const id = opened.channel?.id;
      if (typeof id !== 'string') throw new Error('Slack did not open a direct message.');
      return { channel: id };
    },

    async conversationInfo(channel) {
      // A direct message names its other person in `user`, which the client's type leaves out.
      const found = (await webClient.conversations.info({ channel })).channel as
        | (NonNullable<Awaited<ReturnType<typeof webClient.conversations.info>>['channel']> & { user?: unknown })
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

interface SlackEnvelope {
  ack: () => Promise<void>;
  body: SlackRawEvent;
  type: string;
}
