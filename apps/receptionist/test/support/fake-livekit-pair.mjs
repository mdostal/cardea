// Stand-ins for `livekit-server` and the voice agent worker in the local voice test, run through node
// by a wrapper script. Arguments: <role> <events file> <rooms>, then what the glue passes. The server
// answers `GET /` with 200 on the port its `--config-body` names and holds its RTC TCP and UDP ports. The
// worker holds its health port when `CARDEA_VOICE_WORKER_PORT` names one, joins the link as one job in each
// of the comma-separated <rooms> (after `CARDEA_FAKE_JOIN_DELAY_MS`, when the wrapper sets it), sends one
// caller turn in each and appends every message it gets, with its room, to the events file. With
// `CARDEA_FAKE_HANG_UP` set it closes a job's link once that turn is answered, as a caller hanging up.

import { createSocket } from 'node:dgram';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';

const [role, events, room, ...rest] = process.argv.slice(2);
const note = (event) => appendFileSync(events, `${JSON.stringify(event)}\n`);
note({ role, start: true, args: rest, env: Object.keys(process.env).sort() });

process.on('SIGTERM', () => {
  note({ role, term: true });
  process.exit(0);
});

if (role === 'server') {
  const body = rest[rest.indexOf('--config-body') + 1] ?? '';
  const port = Number(/^port: (\d+)$/m.exec(body)?.[1]);
  createServer((_req, res) => res.writeHead(200).end('OK')).listen(port, '127.0.0.1');
  const tcp = Number(/^ {2}tcp_port: (\d+)$/m.exec(body)?.[1]);
  const udp = Number(/^ {2}udp_port: (\d+)$/m.exec(body)?.[1]);
  // A port that turns out busy is noted, never fatal: the glue's own checks own that.
  const busy = (port) => (error) => note({ role, busy: port, code: error.code });
  if (tcp) createTcpServer().on('error', busy(tcp)).listen(tcp, '127.0.0.1');
  if (udp) createSocket('udp4').on('error', busy(udp)).bind(udp, '127.0.0.1');
} else {
  const health = Number(process.env.CARDEA_VOICE_WORKER_PORT ?? 0);
  if (health)
    createServer((_req, res) => res.writeHead(200).end('OK'))
      .on('error', (error) => note({ role, busy: health, code: error.code }))
      .listen(health, '127.0.0.1');
  const join = (one) => {
    const socket = connect({ host: '127.0.0.1', port: Number(process.env.CARDEA_VOICE_LINK_PORT) }, () => {
      socket.write(`${JSON.stringify({ t: 'hello', key: process.env.CARDEA_VOICE_LINK_KEY, room: one })}\n`);
      socket.write(`${JSON.stringify({ t: 'turn', id: 0, text: 'Hello, I am calling about a project.' })}\n`);
    });
    let buffer = '';
    socket.on('data', (data) => {
      buffer += data.toString('utf8');
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const got = JSON.parse(buffer.slice(0, at));
        note({ role, room: one, got });
        buffer = buffer.slice(at + 1);
        if (got.t === 'turn_done' && process.env.CARDEA_FAKE_HANG_UP) socket.end();
      }
    });
    socket.on('error', () => {});
  };
  setTimeout(
    () => {
      for (const one of room.split(',')) join(one);
    },
    Number(process.env.CARDEA_FAKE_JOIN_DELAY_MS ?? 0),
  );
  setInterval(() => {}, 1000);
}
