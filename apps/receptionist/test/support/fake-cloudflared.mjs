// A stand-in for `cloudflared tunnel --url ...`, run through node by the tunnel tests. The first argument
// is a JSON plan file: { state, runs: [{ url?, exitAfterMs?, exitCode?, grandchild? }], envOut? }. Each start
// takes the next run of the plan (the last one repeats), prints log noise shaped like cloudflared 2026.12.0
// to stderr, then the address if the run has one. It records its environment, arguments and pids in
// `envOut` (one JSON line per start). The addresses in plans are made up.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const [planPath, ...cloudflaredArgs] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const index = existsSync(plan.state) ? Number(readFileSync(plan.state, 'utf8')) : 0;
writeFileSync(plan.state, String(index + 1));
const run = plan.runs[Math.min(index, plan.runs.length - 1)];

let grandchild;
if (run.grandchild) {
  grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid;
}
if (plan.envOut) {
  const record = { env: Object.keys(process.env), args: cloudflaredArgs, pid: process.pid, grandchild };
  appendFileSync(plan.envOut, `${JSON.stringify(record)}\n`);
}

const log = (text) => process.stderr.write(`2026-01-01T00:00:00Z INF ${text}\n`);
log(
  'Thank you for trying Cloudflare Tunnel. Doing so, without a Cloudflare account, is a quick way to experiment and try it out. However, be aware that these account-less Tunnels have no uptime guarantee, are subject to the Cloudflare Online Services Terms of Use (https://www.cloudflare.com/website-terms/), and Cloudflare reserves the right to investigate your use of Tunnels for violations of such terms. If you intend to use Tunnels in production you should use a pre-created named tunnel by following: https://developers.cloudflare.com/cloudflare-one/connections/connect-apps',
);
log('Requesting new quick Tunnel on trycloudflare.com...');
log('POST https://api.trycloudflare.com/tunnel');
process.stdout.write('not a log line: https://example.com/\n');
if (run.url) {
  log('+--------------------------------------------------------------------------------------------+');
  log('|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |');
  log(`|  ${run.url}                                       |`);
  log('+--------------------------------------------------------------------------------------------+');
  log('Version 2026.12.0 (Checksum 0000000000000000000000000000000000000000000000000000000000000000)');
}
if (run.exitAfterMs !== undefined) {
  setTimeout(() => process.exit(run.exitCode ?? 1), run.exitAfterMs);
} else {
  setInterval(() => {}, 1000);
}
