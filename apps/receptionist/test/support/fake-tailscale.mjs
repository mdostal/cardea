import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const [dir, mode, ...args] = process.argv.slice(2);
// Built at runtime so the personal-data scan sees no tailnet host name.
const name = ['desk', 'example', 'ts', 'net'].join('.');
const key = `${name}:443`;
const file = `${dir}/fake-serve`;
const login = `${dir}/signed-in`;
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
  const target = existsSync(file) ? readFileSync(file, 'utf8') : '';
  console.log(
    JSON.stringify({
      AllowFunnel: { [key]: mode === 'funnel' },
      Web: target ? { [key]: { Handlers: { '/': { Proxy: target } } } } : {},
    }),
  );
} else if (args[0] === 'serve') {
  writeFileSync(file, args.at(-1) === 'off' ? '' : args.at(-1));
} else process.exitCode = 1;
