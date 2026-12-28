// Discord on loopback: the HTTP calls and the gateway WebSocket that `channel.discord` uses, so a test
// runs everything below Cardea's transport too. Servers, people and tokens are invented.
import websocket from '@fastify/websocket';
import Fastify from 'fastify';

interface Socket {
  send(data: string): void;
  close(code?: number): void;
  on(event: 'message', listener: (data: Buffer) => void): void;
}

interface Sent {
  op: number;
  d: Record<string, unknown> | number | null;
}

export const BOT_ID = '100000000000000001';

export async function fakeDiscordServer({ heartbeatMs = 60_000, acks = true } = {}) {
  const calls: { method: string; path: string; authorization: string; body: unknown }[] = [];
  const sent: Sent[] = [];
  const answers: { status: number; body: unknown }[] = [];
  const limit = { total: 1000, remaining: 1000, reset_after: 3_600_000, max_concurrency: 1 };
  let socket: Socket | undefined;
  let refuse: number | undefined;
  let resumable = true;
  let seq = 0;
  let sessions = 0;

  const dispatch = (t: string, d: unknown) => {
    seq += 1;
    socket?.send(JSON.stringify({ op: 0, t, s: seq, d }));
  };

  const app = Fastify();
  await app.register(websocket);
  app.get('/gateway', { websocket: true }, (opened: Socket) => {
    socket = opened;
    opened.on('message', (data) => {
      const message = JSON.parse(String(data)) as Sent;
      sent.push(message);
      if (message.op === 1 && acks) opened.send(JSON.stringify({ op: 11 }));
      if (message.op === 2) {
        if (refuse !== undefined) return opened.close(refuse);
        sessions += 1;
        dispatch('READY', { session_id: `session-${sessions}`, resume_gateway_url: gateway, user: { id: BOT_ID } });
      }
      if (message.op === 6) {
        if (resumable) dispatch('RESUMED', {});
        else opened.send(JSON.stringify({ op: 9, d: false }));
      }
    });
    opened.send(JSON.stringify({ op: 10, d: { heartbeat_interval: heartbeatMs } }));
  });
  app.all('/api/*', async (req, reply) => {
    const path = req.url.replace('/api', '');
    calls.push({
      method: req.method,
      path,
      authorization: String(req.headers.authorization ?? ''),
      body: req.body ?? null,
    });
    const answer = answers.shift();
    if (answer !== undefined) return reply.status(answer.status).send(answer.body);
    if (path === '/gateway/bot') return { url: gateway, shards: 1, session_start_limit: limit };
    return { id: `9000000000000000${String(calls.length).padStart(2, '0')}` };
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const gateway = `${address.replace('http', 'ws')}/gateway`;

  return {
    apiUrl: `${address}/api`,
    calls,
    /** What the bot sent on the gateway, heartbeats left out. */
    said: () => sent.filter(({ op }) => op !== 1),
    heartbeats: () => sent.filter(({ op }) => op === 1),
    posted: () => calls.filter(({ path }) => path.endsWith('/messages')),
    limit,
    dispatch,
    /** Answers the next HTTP call with this instead. */
    answerOnce: (status: number, body: unknown) => void answers.push({ status, body }),
    /** Closes every new session with this code, or accepts them again. */
    refuse(code?: number) {
      refuse = code;
    },
    /** A session asked to be taken up again is no longer known. */
    forgetSessions() {
      resumable = false;
    },
    send: (op: number, d?: unknown) => socket?.send(JSON.stringify({ op, d })),
    drop: (code = 1_011) => socket?.close(code),
    async close() {
      socket?.close();
      await app.close();
    },
  };
}
