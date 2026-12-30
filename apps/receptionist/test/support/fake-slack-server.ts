// Slack on loopback: the Web API calls and the Socket Mode WebSocket that Slack's own client uses, so a
// test runs everything below Cardea's transport too. Workspaces, people and tokens are invented.
import websocket from '@fastify/websocket';
import Fastify from 'fastify';

interface Socket {
  send(data: string): void;
  close(): void;
  on(event: 'message', listener: (data: Buffer) => void): void;
}

export async function fakeSlackServer() {
  const calls: { method: string; token: string; body: Record<string, string> }[] = [];
  const acks: string[] = [];
  const sockets = new Set<Socket>();
  let refuse: string | undefined;
  let seq = 0;
  /** What the next posts get in place of an answer. */
  const next: ('lost' | { retryAfter: number } | { status: number } | { error: string } | { body: string })[] = [];

  const app = Fastify();
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );
  await app.register(websocket);
  app.get('/socket', { websocket: true }, (socket: Socket) => {
    sockets.add(socket);
    socket.on('message', (data) => void acks.push((JSON.parse(String(data)) as { envelope_id: string }).envelope_id));
    socket.send(JSON.stringify({ type: 'hello' }));
  });
  app.post('/api/:method', async (req, reply) => {
    const { method } = req.params as { method: string };
    calls.push({
      method,
      token: String(req.headers.authorization ?? '').replace('Bearer ', ''),
      body: (req.body ?? {}) as Record<string, string>,
    });
    if (method === 'apps.connections.open') {
      if (refuse !== undefined) return { ok: false, error: refuse };
      return { ok: true, url: `${address.replace('http', 'ws')}/socket` };
    }
    const instead = method === 'chat.postMessage' ? next.shift() : undefined;
    if (instead === 'lost') {
      req.raw.socket.destroy();
      return reply.hijack();
    }
    if (instead !== undefined) {
      if ('body' in instead) return reply.type('text/html').send(instead.body);
      if ('error' in instead) return { ok: false, error: instead.error };
      if ('status' in instead) return reply.status(instead.status).send('');
      return reply.status(429).header('retry-after', String(instead.retryAfter)).send('');
    }
    return { ok: true, ts: `1700000000.${String(++seq).padStart(6, '0')}` };
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });

  return {
    apiUrl: `${address}/api/`,
    calls,
    acks,
    connections: () => calls.filter((call) => call.method === 'apps.connections.open').length,
    posted: () => calls.filter((call) => call.method === 'chat.postMessage'),
    /** The next post is taken and its answer lost, or answered with this. */
    answerPost: (...answers: typeof next) => void next.push(...answers),
    /** Refuses the next connections with this error, or accepts them again. */
    refuse(error?: string) {
      refuse = error;
    },
    /** Sends one Events API envelope down the open socket. */
    send(eventId: string, event: Record<string, unknown>, envelope: Record<string, unknown> = {}) {
      const payload = {
        type: 'event_callback',
        event_id: eventId,
        team_id: 'T0EXAMPLE',
        authorizations: [{ team_id: 'T0EXAMPLE', user_id: 'U0BOTSELF', is_bot: true }],
        event,
        ...envelope,
      };
      for (const socket of sockets) {
        socket.send(JSON.stringify({ type: 'events_api', envelope_id: `env-${eventId}`, payload }));
      }
    },
    /** Slack ends the connection, as it does when it moves a client to another host. */
    drop() {
      for (const socket of sockets) socket.close();
      sockets.clear();
    },
    async close() {
      for (const socket of sockets) socket.close();
      await app.close();
    },
  };
}
