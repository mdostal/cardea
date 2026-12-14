// One receptionist with `channel.a2a`, for its tests (c4-a2a-exposure): the real adapter under the real
// runner, host, engine and guard of `textRig`, its peers in the receptionist's own database, and its two
// routes behind the real public listener on loopback. The agents are HTTP requests. Nothing else is
// reached, the clock is the rig's, and the model is a scripted fake that counts its calls.
import { createA2aChannel } from '../../../../src/adapters/channel/a2a/channel.js';
import { A2A_ROUTES } from '../../../../src/adapters/channel/a2a/descriptor.js';
import { A2A_CHANNEL_ID, A2aSettingsSchema } from '../../../../src/adapters/channel/a2a/settings.js';
import { createAgentPeerServices, createAgentPeers } from '../../../../src/core/agent-peers.js';
import { newRouteId } from '../../../../src/public/route-id.js';
import { type TextRigOptions, textRig } from '../../../channels/text/rig.js';
import { memoryBindings, mountedServer, send, until } from '../../../public/support.js';

export const ADDRESS = 'https://desk.example.com';
const BY = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;

// biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the answer it asked for.
export type Rpc = { status: number; body: any; raw: string };

export interface AgentPeer {
  id: string;
  token: string;
}

/** The words of a task's answer, or of the refusal in its status. */
export const textsOf = (task: {
  artifacts?: { parts: { text?: string }[] }[];
  status: { message?: { parts: { text?: string }[] } };
}): (string | undefined)[] =>
  [...(task.artifacts ?? []), ...(task.status.message === undefined ? [] : [task.status.message])].flatMap((a) =>
    a.parts.map((p) => p.text),
  );

let nextMessage = 0;
/** A message of protocol 0.3 with one text part. */
export const message = (text: string, more: Record<string, unknown> = {}) => ({
  kind: 'message',
  role: 'user',
  messageId: `m-${++nextMessage}`,
  parts: [{ kind: 'text', text }],
  ...more,
});

export async function a2aRig(opts: Omit<TextRigOptions, 'parts' | 'channelId'> & { settings?: unknown } = {}) {
  const { settings, ...rest } = opts;
  const address: { now: string | undefined } = { now: ADDRESS };
  let a2a: ReturnType<typeof createA2aChannel> | undefined;
  const rig = await textRig({
    ...rest,
    channelId: A2A_CHANNEL_ID,
    parts: ({ time, home, slug }) => {
      a2a = createA2aChannel({
        settings: A2aSettingsSchema.parse(settings ?? {}),
        peers: createAgentPeers(home, slug),
        publicAddress: async () => address.now,
        clock: time.clock,
        timers: time.timers,
        onError: (error) => void rig.errors.push(error),
      });
      return a2a.parts;
    },
  });
  const channel = a2a as NonNullable<typeof a2a>;
  const routeId = newRouteId();
  const server = await mountedServer({
    adapters: [{ adapterId: A2A_CHANNEL_ID, capability: 'channel', routes: A2A_ROUTES }],
    ...memoryBindings({
      [routeId]: {
        scopeId: rig.slug,
        adapterId: A2A_CHANNEL_ID,
        instance: { routeHandlers: { http: channel.http, ws: {} } },
      },
    }),
  });
  const peers = createAgentPeerServices();
  const { home, slug } = rig;
  const cardUrl = `${server.url}/hooks/${routeId}/agent-card`;
  const endpointUrl = `${server.url}/hooks/${routeId}/a2a`;

  /** A raw request to the endpoint. */
  async function post(body: string | Buffer, headers: Record<string, string> = {}): Promise<Rpc> {
    const answer = await send(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    return { status: answer.status, raw: answer.body, body: answer.body === '' ? undefined : JSON.parse(answer.body) };
  }

  return {
    ...rig,
    a2a: channel,
    address,
    routeId,
    peers,
    server,
    cardUrl,
    endpointUrl,
    post,
    by: BY,
    /** A peer with a token, made as the operator's two commands make it. */
    async peer(label = 'Example agent'): Promise<AgentPeer> {
      const added = await peers.add(home, { slug, label }, BY);
      if (!added.ok) throw new Error(added.reason);
      const made = await peers.makeToken(home, { slug, peer: added.peer.id }, BY);
      if (!made.ok) throw new Error(made.reason);
      return { id: added.peer.id, token: made.token };
    },
    /** One JSON-RPC request; `version` absent is a client of protocol 0.3. */
    rpc(
      method: string,
      params: unknown,
      as: { token?: string } | undefined,
      version?: string,
      id: string | number = 1,
    ): Promise<Rpc> {
      return post(JSON.stringify({ jsonrpc: '2.0', id, method, params }), {
        ...(as?.token === undefined ? {} : { authorization: `Bearer ${as.token}` }),
        ...(version === undefined ? {} : { 'a2a-version': version }),
      });
    },
    /** `message/send` with one line of text; answers the task. */
    async say(as: AgentPeer, text: string, contextId?: string) {
      const answer = await this.rpc(
        'message/send',
        { message: message(text, contextId === undefined ? {} : { contextId }) },
        as,
      );
      if (answer.body.error !== undefined) throw new Error(JSON.stringify(answer.body.error));
      return answer.body.result;
    },
    until,
    /** The audit rows of requests, in order. */
    requests: () =>
      rig.store.all<{ subject_id: string | null; method: string; reason: string }>(
        "select * from audit_log where kind = 'a2a_request' order by rowid",
      ),
  };
}

export type A2aRig = Awaited<ReturnType<typeof a2aRig>>;

/** Rigs that are closed after each test. */
export function rigs() {
  const open: { close(): Promise<void> }[] = [];
  return {
    async make(...args: Parameters<typeof a2aRig>): Promise<A2aRig> {
      const made = await a2aRig(...args);
      open.push(made);
      return made;
    },
    async closeAll() {
      for (const made of open.splice(0)) await made.close();
    },
  };
}
