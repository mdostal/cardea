// Stand-ins for `livekit-server` and the voice agent worker in the local voice test, run through node
// by a wrapper script. Arguments: <role> <events file> <room>, then what the glue passes. The server
// answers `GET /` with 200 on the port its `--config-body` names. The worker joins the link as one job
// in <room>, sends one caller turn and appends every message it gets to the events file.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';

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
} else {
  const socket = connect({ host: '127.0.0.1', port: Number(process.env.CARDEA_VOICE_LINK_PORT) }, () => {
    socket.write(`${JSON.stringify({ t: 'hello', key: process.env.CARDEA_VOICE_LINK_KEY, room })}\n`);
    socket.write(`${JSON.stringify({ t: 'turn', id: 0, text: 'Hello, I am calling about a project.' })}\n`);
  });
  let buffer = '';
  socket.on('data', (data) => {
    buffer += data.toString('utf8');
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      note({ role, got: JSON.parse(buffer.slice(0, at)) });
      buffer = buffer.slice(at + 1);
    }
  });
  socket.on('error', () => {});
  setInterval(() => {}, 1000);
}
