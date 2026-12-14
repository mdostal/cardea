// A2A adapter harness for the message channel conformance suite (c4-a2a-exposure, C4.70). The person is
// a peer that does not wait for its answer. A2A posts nothing by itself: what the receptionist says
// while nobody asks is kept for the peer's next message, and that is what `delivered` reads. The
// protocol has no own or automated posts and no edits.
import { createA2aChannel } from '../../../src/adapters/channel/a2a/channel.js';
import { A2A_ROUTE_ENDPOINT } from '../../../src/adapters/channel/a2a/endpoint.js';
import { A2aSettingsSchema } from '../../../src/adapters/channel/a2a/settings.js';
import type { PublicHttpHandler } from '../../../src/contracts/public-routes.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

const PEER = 'peer_00000000c0f02a2a';
const TOKEN = 'conformance-token';

export const harness: MessageHarnessFile = {
  id: 'channel.a2a',
  async create() {
    const channel = createA2aChannel({
      settings: A2aSettingsSchema.parse({}),
      peers: { identify: async (token) => (token === TOKEN ? PEER : undefined), record: async () => {} },
      publicAddress: async () => 'https://desk.example.com',
      clock: { now: () => 1_700_000_000_000 },
      onError: (error) => {
        throw error;
      },
    });
    const endpoint = channel.http[A2A_ROUTE_ENDPOINT] as PublicHttpHandler;
    let sent = 0;
    const send = async (text: string, contextId: string | undefined, files = 0) => {
      sent += 1;
      const answer = await endpoint({
        method: 'POST',
        routeId: 'conformance',
        pathSuffix: A2A_ROUTE_ENDPOINT,
        path: '/',
        query: '',
        headers: { authorization: `Bearer ${TOKEN}`, 'a2a-version': '1.0' },
        rawBody: Buffer.from(
          JSON.stringify({
            jsonrpc: '2.0',
            id: sent,
            method: 'SendMessage',
            params: {
              message: {
                role: 'ROLE_USER',
                messageId: `m-${sent}`,
                ...(contextId === undefined ? {} : { contextId }),
                parts: [{ text }, ...Array.from({ length: files }, () => ({ raw: 'aGVsbG8=', filename: 'note.txt' }))],
              },
              configuration: { returnImmediately: true },
            },
          }),
        ),
      });
      return JSON.parse(String(answer.body)).result.task as { id: string; contextId: string };
    };
    // Nothing listens yet, so this only opens the conversation the harness is about.
    const { contextId } = await send('Hello.', undefined);
    const thread = { id: `${PEER}:${contextId}` };
    return {
      parts: channel.parts,
      thread,
      person: async (text, opts = {}) => (await send(text, contextId, opts.attachments)).id,
      delivered: () => channel.waiting(thread.id),
      dispose: () => channel.parts.dispose(),
    };
  },
};
