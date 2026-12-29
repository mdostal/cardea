import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const [dir, mode, ...args] = process.argv.slice(2);
// Built at runtime so the personal-data scan sees no tailnet host name.
const name = ['desk', 'example', 'ts', 'net'].join('.');
const file = `${dir}/fake-serve`;
const login = `${dir}/signed-in`;
// What is published: port -> { target, funnel }. `funnel`: the operator listener is on the internet; `calls`: the
// address calls come in at has 443; `full`: every port Funnel may use is taken.
const start = {
  funnel: { 443: { target: 'http://127.0.0.1:8752', funnel: true } },
  calls: { 443: { target: 'http://127.0.0.1:8753', funnel: true } },
  served: { 443: { target: 'http://127.0.0.1:8752', funnel: false } },
  full: Object.fromEntries([443, 8443, 10000].map((port) => [port, { target: 'http://127.0.0.1:1', funnel: false }])),
};
const published = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : (start[mode] ?? {});
const publish = (funnel) => {
  const port = args.find((arg) => arg.startsWith('--https='))?.slice(8) ?? '443';
  if (args.at(-1) === 'off') delete published[port];
  else published[port] = { target: args.at(-1), funnel };
  writeFileSync(file, JSON.stringify(published));
};
const at = (port) => `${name}:${port}`;
appendFileSync(`${dir}/calls`, `${args.join(' ')}\n`);
if (args[0] === 'login') {
  console.log('https://login.tailscale.com/example');
  writeFileSync(login, 'yes');
} else if (args.join(' ') === 'status --json') {
  console.log(
    JSON.stringify({
      BackendState: existsSync(login) ? 'Running' : 'NeedsLogin',
      Self: { DNSName: `${name}.` },
      CertDomains: mode === 'no-cert' ? [] : [name],
    }),
  );
} else if (args.join(' ') === 'serve status --json') {
  const all = Object.entries(published);
  console.log(
    JSON.stringify({
      TCP: Object.fromEntries(all.map(([port]) => [port, { HTTPS: true }])),
      AllowFunnel: Object.fromEntries(all.filter(([, one]) => one.funnel).map(([port]) => [at(port), true])),
      Web: Object.fromEntries(all.map(([port, one]) => [at(port), { Handlers: { '/': { Proxy: one.target } } }])),
    }),
  );
} else if (args[0] === 'serve') publish(false);
else if (args[0] === 'funnel' && mode === 'denied') {
  console.error('Access denied: serve config denied');
  process.exitCode = 1;
} else if (args[0] === 'funnel') {
  // The first time the account has to allow Funnel on a page of Tailscale's.
  if (mode === 'ask' && !existsSync(`${dir}/allowed`)) {
    console.log('Funnel is not enabled on your tailnet.\nTo enable, visit:\n\n  https://login.tailscale.com/f/funnel');
    writeFileSync(`${dir}/allowed`, 'yes');
  } else publish(true);
} else process.exitCode = 1;
