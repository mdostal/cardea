// A stand-in for `livekit-server --dev` or the voice agent worker, run through node by the supervisor
// tests. Arguments: <role> <events file> <port or -> <ready after ms> <exit after ms or -> <exit code>.
// The server role answers `GET /` with 406 "Not Ready" until it is ready, then 200 "OK", like the real
// dev server's health check. Every step is appended to the events file as one line.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [role, events, port, readyAfterMs, exitAfterMs, exitCode] = process.argv.slice(2);
const note = (event) => appendFileSync(events, `${event}\n`);

// Before the first event: a test may stop the child as soon as it reads that event.
process.on('SIGTERM', () => {
  note(`${role}-term`);
  process.exit(0);
});
note(`${role}-start`);

if (role === 'server') {
  const readyAt = Date.now() + Number(readyAfterMs);
  let announced = false;
  createServer((_req, res) => {
    if (Date.now() < readyAt) {
      res.writeHead(406).end('Not Ready');
      return;
    }
    if (!announced) {
      announced = true;
      note('server-ready');
    }
    res.writeHead(200).end('OK');
  }).listen(Number(port), '127.0.0.1');
} else {
  setInterval(() => {}, 1000);
}

if (exitAfterMs !== '-') setTimeout(() => process.exit(Number(exitCode)), Number(exitAfterMs));
