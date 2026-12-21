// The one public entrance of a `scripts/live-acceptance` run (PANT-2788). The public address (a quick
// tunnel on a live run, the fake network's delivery on a fake one) points here; paths under /la/ go to
// the script's phones, everything else to the install's public listener. Requests and sockets pass
// through unchanged, signature headers included, and every carrier callback is recorded: the path, the
// form fields and the signature header names. The recordings, sanitised, become the carrier fixtures.
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import type { LoopbackServer } from '../support/pack-servers.js';

export interface Recorded {
  /** Who got it: the install or the script's phones. */
  to: 'install' | 'phones';
  method: string;
  path: string;
  /** The form fields, as sent. */
  params: Record<string, string>;
  /** The carrier headers present (signature and nonce), names only. */
  headers: string[];
  /** A socket upgrade rather than a request. */
  socket: boolean;
}

export interface Proxy extends LoopbackServer {
  port: number;
  recorded: Recorded[];
}

const PHONES = /^\/la\//;

/** `port` 0 takes a free one; a live run with its own public address names the port that address reaches. */
export async function recordingProxy(installPort: number, phonesPort: number, port = 0): Promise<Proxy> {
  const recorded: Recorded[] = [];
  const piped = new Set<{ destroy(): void }>();
  const target = (path: string) => (PHONES.test(path) ? phonesPort : installPort);
  const carrierHeaders = (headers: Record<string, unknown>) =>
    Object.keys(headers)
      .filter((name) => name.startsWith('x-plivo-'))
      .sort();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const path = new URL(req.url ?? '/', 'http://proxy').pathname;
      const form = String(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded');
      recorded.push({
        to: PHONES.test(path) ? 'phones' : 'install',
        method: req.method ?? 'GET',
        path,
        params: form ? Object.fromEntries(new URLSearchParams(body.toString('utf8'))) : {},
        headers: carrierHeaders(req.headers),
        socket: false,
      });
      const upstream = request(
        { host: '127.0.0.1', port: target(path), method: req.method, path: req.url, headers: req.headers },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on('error', () => res.writeHead(502).end());
      upstream.end(body);
    });
  });
  // A socket is passed through byte for byte: the upgrade request is written again, then piped both ways.
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://proxy').pathname;
    recorded.push({
      to: PHONES.test(path) ? 'phones' : 'install',
      method: 'GET',
      path,
      params: {},
      headers: carrierHeaders(req.headers),
      socket: true,
    });
    const upstream = connect(target(path), '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    piped.add(upstream).add(socket);
    const end = () => {
      upstream.destroy();
      socket.destroy();
      piped.delete(upstream);
      piped.delete(socket);
    };
    upstream.on('error', end);
    socket.on('error', end);
    upstream.on('close', end);
    socket.on('close', end);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port }, resolve);
  });
  const bound = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${bound}`,
    port: bound,
    recorded,
    close: () =>
      new Promise((resolve) => {
        for (const each of piped) each.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
