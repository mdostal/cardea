// A fake Deepgram on loopback for the fake run of `scripts/live-acceptance` (PANT-2788). It answers the
// two calls the Plivo channel makes (`media.ts`): POST /v1/speak returns a line as text-audio bytes, and
// the /v1/listen socket turns text-audio bytes back into one final `Results` frame per line. Both check
// the `Token <key>` header the channel sends. The test pack maps api.deepgram.com here.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { LoopbackServer } from '../support/pack-servers.js';
import { encodeSpeech, SpeechDecoder } from './text-audio.js';

export interface FakeDeepgram extends LoopbackServer {
  /** Every line the install asked to have spoken. */
  spoken: string[];
  /** Every line the install's listener heard. */
  heard: string[];
  /** Listen sockets opened (one per call). */
  listens: number;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function fakeDeepgram(key: string): Promise<FakeDeepgram> {
  const spoken: string[] = [];
  const heard: string[] = [];
  let listens = 0;
  const authorised = (req: IncomingMessage) => req.headers.authorization === `Token ${key}`;
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://deepgram');
      if (req.method !== 'POST' || url.pathname !== '/v1/speak') return res.writeHead(404).end();
      if (!authorised(req)) return res.writeHead(401).end();
      const { text } = JSON.parse(await readBody(req)) as { text: string };
      spoken.push(text);
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(encodeSpeech(text));
    })().catch(() => res.writeHead(500).end());
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://deepgram').pathname !== '/v1/listen' || !authorised(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      listens += 1;
      const decoder = new SpeechDecoder();
      ws.on('message', (data: Buffer) => {
        for (const line of decoder.push(data)) {
          heard.push(line);
          const alternatives = [{ transcript: line }];
          ws.send(JSON.stringify({ type: 'Results', channel: { alternatives }, is_final: true, speech_final: true }));
        }
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    spoken,
    heard,
    get listens() {
      return listens;
    },
    close: () =>
      new Promise((resolve) => {
        for (const ws of sockets.clients) ws.terminate();
        sockets.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
