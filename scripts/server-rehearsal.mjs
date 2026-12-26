#!/usr/bin/env node
// server-rehearsal (PANT-2886): from an empty Debian server to an answered call, and everything after it, in
// rootless Podman containers on this machine. Opt-in: scripts/verify does not run it.
//
//   node scripts/server-rehearsal.mjs --storage <folder> [--debian 13] [--memory 4g] [--keep]
//
// It rents nothing and reaches no phone company. Three containers with systemd play the server, a computer at home
// and the outside world (a phone company with a certificate authority of its own, a DNS server, a caller; see
// server-rehearsal-world.mjs). The certificates of the public address come from Caddy's local authority. It uses the
// committed state of this checkout, signs two throwaway releases of it with a key made for the run, and needs about
// 12 GB in <folder>, 8 GB of memory, the internet for packages, and 20 to 40 minutes.
import { execFileSync, spawn } from 'node:child_process';
import { createPublicKey, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALLER, NUMBER, REPLY } from './server-rehearsal-world.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const debian = option('--debian') ?? '13';
if (!option('--storage') || !['12', '13'].includes(debian)) {
  process.stderr.write('usage: server-rehearsal.mjs --storage <folder> [--debian 12|13] [--memory 4g] [--keep]\n');
  process.exit(2);
}
// The size the guide names, with no swap.
const memory = option('--memory') ?? '4g';
const storage = resolve(option('--storage'));
const work = join(storage, 'rehearsal');
const NET = '10.89.78';
const SERVER = { name: 'cardea-rehearsal-server', ip: `${NET}.10` };
const HOME = { name: 'cardea-rehearsal-home', ip: `${NET}.20` };
const WORLD = { name: 'cardea-rehearsal-world', ip: `${NET}.3` };
const NETWORK = 'cardea-rehearsal';
const ADDRESS = 'calls.studio.example';
const SLUG = 'studio';
// Invented for this run; no real account has them.
const LAB_SID = `AC${randomBytes(16).toString('hex')}`;
const LAB_TOKEN = randomBytes(16).toString('hex');
const started = Date.now();
const results = [];

const say = (text) => process.stdout.write(`[${Math.round((Date.now() - started) / 1000)}s] ${text}\n`);
function proven(what, detail = '') {
  results.push(what);
  say(`PROVEN ${what}${detail ? `: ${detail}` : ''}`);
}
function expect(ok, what, seen) {
  if (ok) return;
  throw new Error(`${what}; saw ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`);
}

const PODMAN = [
  '--root',
  join(storage, 'storage'),
  '--runroot',
  join(storage, 'run'),
  '--network-config-dir',
  join(storage, 'net'),
];
function podman(argv, opts = {}) {
  try {
    return execFileSync('podman', [...PODMAN, ...argv], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...opts,
    });
  } catch (error) {
    const said = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n').slice(-15).join('\n');
    throw new Error(`podman ${argv.slice(0, 4).join(' ')} … failed: ${said}`);
  }
}
const sh = (box, script, opts) => podman(['exec', '-i', box.name, 'bash', '-c', `set -e -o pipefail\n${script}`], opts);
const world = (box, ...argv) =>
  JSON.parse(
    podman([
      'exec',
      '-e',
      `LAB_SID=${LAB_SID}`,
      '-e',
      `LAB_TOKEN=${LAB_TOKEN}`,
      '-e',
      'NODE_EXTRA_CA_CERTS=/lab/trust.pem',
      box.name,
      '/lab-node/bin/node',
      '/lab/world.mjs',
      ...argv,
    ]),
  );

/** Runs a command in a container at a terminal and answers its questions as a person who says yes. */
function atTerminal(box, command) {
  const inner = ['podman', ...PODMAN, 'exec', '-it', box.name, 'bash', '-lc', command]
    .map((one) => `'${one.replaceAll("'", `'\\''`)}'`)
    .join(' ');
  return new Promise((done, fail) => {
    const child = spawn('script', ['-qfec', `stty cols 200 rows 50; ${inner}`, '/dev/null'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let out = '';
    let from = 0;
    let typed = false;
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (typed) {
        // The question is drawn once more, closed, when the answer is taken.
        const taken = out.indexOf('◇', from);
        if (taken < 0) return;
        from = taken;
        typed = false;
      }
      const question = /◆[^◆]*Type yes to\s+confirm\.[^└]*└/.exec(out.slice(from));
      if (question === null) return;
      from += question.index + question[0].length;
      typed = true;
      child.stdin.write('yes\r');
    });
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) done(out);
      else fail(new Error(`"${command}" ended with ${code}: ${out.slice(-1500)}`));
    });
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(1000);
  }
  throw new Error(`${what} did not happen in ${seconds} s; last: ${JSON.stringify(last)}`);
}

/** Two signed releases of the committed state, the second one newer, with the run's key trusted by both. */
function releases() {
  const source = join(work, 'source');
  const git = (...argv) =>
    execFileSync(
      'git',
      [
        '-C',
        source,
        '-c',
        'user.name=Rehearsal',
        '-c',
        'user.email=rehearsal@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...argv,
      ],
      { encoding: 'utf8' },
    );
  execFileSync('git', ['clone', '-q', '--shared', root, source]);
  const node = (...argv) => execFileSync(process.execPath, argv, { cwd: source, encoding: 'utf8' });
  node('scripts/release-sign.mjs', '--new-key', join(work, 'key.pem'), join(source, 'release-keys', 'rehearsal.pem'));
  createPublicKey(readFileSync(join(source, 'release-keys', 'rehearsal.pem')));
  const now = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version.replace(/-.*/, '');
  const versions = [`${now}-rehearsal.1`, `${now}-rehearsal.2`];
  for (const version of versions) {
    for (const file of [join(source, 'package.json'), join(source, 'apps', 'receptionist', 'package.json')]) {
      writeFileSync(file, readFileSync(file, 'utf8').replace(/"version": "[^"]+"/, `"version": "${version}"`));
    }
    git('add', '-A');
    git('commit', '-qm', `rehearsal ${version}`);
    git('tag', `v${version}`);
    node('scripts/release-sign.mjs', `v${version}`, '--key', join(work, 'key.pem'), '--out', join(work, 'lab'));
  }
  cpSync(join(source, 'release-keys', 'rehearsal.pem'), join(work, 'lab', 'rehearsal.pem'));
  cpSync(join(source, 'scripts', 'install-server'), join(work, 'lab', 'install-server'));
  return versions;
}

/** A certificate authority of the run's own, and the phone company's certificate from it. */
function certificates() {
  const lab = join(work, 'lab');
  const openssl = (...argv) => execFileSync('openssl', argv, { cwd: lab, stdio: 'pipe' });
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
    '-days',
    '2',
    '-subj',
    '/CN=Rehearsal authority',
  );
  openssl(
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'carrier.key',
    '-out',
    'carrier.csr',
    '-subj',
    '/CN=api.twilio.com',
  );
  writeFileSync(join(lab, 'names.ext'), 'subjectAltName=DNS:api.twilio.com,DNS:pricing.twilio.com\n');
  openssl(
    'x509',
    '-req',
    '-in',
    'carrier.csr',
    '-CA',
    'ca.crt',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '2',
    '-extfile',
    'names.ext',
    '-out',
    'carrier.crt',
  );
  cpSync(join(lab, 'ca.crt'), join(lab, 'trust.pem'));
}

function boxes() {
  const image = `cardea-rehearsal-debian:${debian}`;
  const recipe = `FROM docker.io/library/debian:${debian}\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd systemd-sysv openssh-server iproute2 procps sudo dbus >/dev/null && rm -rf /usr/sbin/policy-rc.d /var/lib/apt/lists/* /etc/ssh/ssh_host_*\nRUN systemctl mask systemd-firstboot.service systemd-networkd-wait-online.service\nCMD ["/sbin/init"]\n`;
  writeFileSync(join(work, 'Containerfile'), recipe);
  podman(['build', '-q', '-t', image, '-f', join(work, 'Containerfile'), work]);
  if (!podman(['network', 'ls', '--format', '{{.Name}}']).split('\n').includes(NETWORK)) {
    podman(['network', 'create', '--disable-dns', '--subnet', `${NET}.0/24`, NETWORK]);
  }
  const nodeDir = dirname(dirname(process.execPath));
  for (const box of [WORLD, SERVER, HOME]) {
    podman(['rm', '-f', '-t', '2', box.name], { stdio: 'pipe' });
    podman([
      'run',
      '-d',
      '--name',
      box.name,
      '--hostname',
      box.name,
      '--systemd=always',
      '--cap-add',
      'NET_ADMIN',
      ...(box === SERVER ? ['--memory', memory, '--memory-swap', memory, '--cpus', '2'] : []),
      '--network',
      `${NETWORK}:ip=${box.ip}`,
      ...(box === WORLD
        ? []
        : [
            '--dns',
            WORLD.ip,
            '--add-host',
            `api.twilio.com:${WORLD.ip}`,
            '--add-host',
            `pricing.twilio.com:${WORLD.ip}`,
          ]),
      '-v',
      `${join(work, 'lab')}:/lab:ro`,
      '-v',
      `${nodeDir}:/lab-node:ro`,
      image,
    ]);
  }
  sh(
    WORLD,
    `mkdir -p /root/lab && cat > /etc/systemd/system/lab.service <<EOF
[Service]
Environment=LAB_SID=${LAB_SID} LAB_TOKEN=${LAB_TOKEN}
ExecStart=/lab-node/bin/node /lab/world.mjs serve /lab
Restart=always
EOF
systemctl daemon-reload && systemctl start lab`,
  );
  // Host keys of its own, as a rented server makes them at its first start.
  sh(SERVER, 'ssh-keygen -A >/dev/null; systemctl reset-failed ssh; systemctl restart ssh');
  // The world asks its own name server.
  sh(WORLD, 'sleep 1; cp /etc/resolv.conf /root/upstream; systemctl is-active lab');
}

/** The model server on the machine's own loopback, as a local model would be. */
const model = (box) =>
  sh(
    box,
    `cat > /etc/systemd/system/lab-model.service <<EOF
[Service]
ExecStart=/lab-node/bin/node /lab/world.mjs llm
Restart=always
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable -q --now lab-model`,
  );

/** Lets the installed Cardea trust the run's two authorities. A real server needs none of this. */
function trustLab() {
  const caddyRoot = sh(SERVER, 'cat /var/lib/cardea-web/caddy/pki/authorities/local/root.crt');
  writeFileSync(join(work, 'lab', 'trust.pem'), `${readFileSync(join(work, 'lab', 'ca.crt'), 'utf8')}${caddyRoot}`);
  sh(
    SERVER,
    `d=/var/lib/cardea/.config/systemd/user/cardea.service.d; install -d -o cardea -g cardea $d
printf '[Service]\\nEnvironment=NODE_EXTRA_CA_CERTS=/lab/trust.pem\\n' > $d/lab.conf
u="runuser -u cardea -- env XDG_RUNTIME_DIR=/run/user/$(id -u cardea) systemctl --user"; cd /; $u daemon-reload; $u restart cardea.service`,
  );
}

const ANSWERS = `slug: ${SLUG}
brand: "Example Studio"
blurb: "Design consulting."
type: incoming-calls
adapters.llm: llm.openai-compatible
llm.openai-compatible.baseUrl: "http://127.0.0.1:11434/v1"
llm.openai-compatible.model: other
llm.openai-compatible.model_other: "rehearsal"
screening.fit_criteria: "A client with an active project"
recording.audio_default: false
reach.browser_voice: false
reach.phone: false
`;

/** The operator page through the tunnel, as the browser at home uses it. */
async function signIn() {
  const shown = await atTerminal(SERVER, 'cardea ui pair');
  const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(shown)?.[1];
  expect(code !== undefined, 'cardea ui pair printed no code', shown);
  const session = world(HOME, 'page', 'http://127.0.0.1:18752/', code);
  expect(session.status === 200, 'the page refused the code', session);
  const ask = (path, body) => {
    const said = sh(
      HOME,
      `curl -sS --max-time 90 -H 'origin: http://127.0.0.1:18752' -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' -H 'authorization: Bearer ${session.token}' --data-binary @- http://127.0.0.1:18752${path}`,
      { input: JSON.stringify(body) },
    );
    return JSON.parse(said);
  };
  return {
    phone: (body) => ask('/api/v1/ui/phone', { receptionist: SLUG, ...body }),
    call: (name, body = {}) => ask(`/api/v1/operations/${name}`, body),
    approve: (id) => ask('/api/v1/ui/approval', { id, decision: 'approve' }),
  };
}

const tunnel = () =>
  sh(
    HOME,
    `pkill -x ssh || true; setsid nohup ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=5 -N -L 18752:127.0.0.1:8752 root@${SERVER.ip} </dev/null >/tmp/tunnel.log 2>&1 &
for i in $(seq 30); do curl -fsS -o /dev/null http://127.0.0.1:18752/health && exit 0; sleep 1; done; cat /tmp/tunnel.log; exit 1`,
  );

async function answered(when) {
  const heard = await until(
    `an answered call ${when}`,
    () => {
      const call = world(WORLD, 'call', NUMBER);
      return call.said?.includes(REPLY) ? call : Promise.reject(new Error(JSON.stringify(call)));
    },
    90,
  );
  expect(heard.voiceUrl.startsWith(`https://${ADDRESS}/hooks/`), 'the number rings another address', heard);
  expect(heard.unsigned === 403, 'an unsigned call was not refused', heard);
  proven(`a call is answered ${when}`, `"${heard.said}" at https://${ADDRESS}`);
}
async function silent(when) {
  // Settled first: a service that is only just starting answers nothing either.
  await until('the service', () =>
    sh(SERVER, 'curl -fsS --max-time 5 http://127.0.0.1:8752/health >/dev/null; echo up').includes('up'),
  );
  const call = world(WORLD, 'call', NUMBER);
  // 502: nobody is left for the web server to ask.
  expect([404, 502].includes(call.status), `the server still answers ${when}`, call);
  proven(`the server answers no call ${when}`, `HTTP ${call.status}`);
}

/** Copies a folder between the two machines, over ssh as a person would. */
const carry = (from, to) =>
  sh(
    HOME,
    `rsh="ssh -o StrictHostKeyChecking=no"; ${from.startsWith('server:') ? `$rsh root@${SERVER.ip} 'tar -C "$(dirname ${from.slice(7)})" -cf - "$(basename ${from.slice(7)})"' | tar -C ${to} -xf -` : `tar -C "$(dirname ${from})" -cf - "$(basename ${from})" | $rsh root@${SERVER.ip} 'mkdir -p ${to.slice(7)} && tar -C ${to.slice(7)} -xf -'`}`,
  );

const owner = (command) =>
  `runuser -l owner -c 'export XDG_RUNTIME_DIR=/run/user/$(id -u) PATH=$HOME/.local/bin:$PATH; ${command}'`;
const packed = (out) => /(\/[^\s"',]*cardea-install-[0-9TZ-]+)/.exec(out)?.[1];

async function rehearse() {
  mkdirSync(join(work, 'lab'), { recursive: true });
  cpSync(join(root, 'scripts', 'server-rehearsal-world.mjs'), join(work, 'lab', 'world.mjs'));
  writeFileSync(join(work, 'lab', 'dns.json'), '{}');
  say('making two signed releases of this checkout');
  const [first, second] = releases();
  certificates();
  say(`starting Debian ${debian} containers`);
  boxes();
  const install = `bash /lab/install-server --from /lab/cardea-${first}.tar.gz --release-key /lab/rehearsal.pem --public-ip ${SERVER.ip} --tls internal`;

  say('installing Cardea on the empty server');
  // Signed by nobody the server trusts: refused before anything of it runs.
  expect(
    /not signed by a trusted/.test(
      sh(SERVER, `bash /lab/install-server --from /lab/cardea-${first}.tar.gz --public-ip ${SERVER.ip} 2>&1 || true`),
    ),
    'an untrusted release was not refused',
    '',
  );
  proven('a release nobody trusted signed is refused');
  const shown = sh(SERVER, `${install} 2>&1`);
  process.stdout.write(`${shown.trim().replaceAll(/^/gm, '    | ')}\n`);
  expect(
    shown.includes(`ssh -N -L 18752:127.0.0.1:8752 root@${SERVER.ip}`),
    'the tunnel command was not printed',
    shown,
  );
  proven(
    'one command installs an empty server',
    `peak memory of the container ${Math.round(Number(sh(SERVER, 'cat /sys/fs/cgroup/memory.peak')) / 1e6)} MB`,
  );
  const pids = () => sh(SERVER, 'pgrep -u cardea -f "cardea start|main.js start"; pgrep -u cardea-web caddy');
  const before = pids();
  sh(SERVER, `${install} 2>&1`);
  expect(pids() === before, 'running it again restarted something', { before, now: pids() });
  proven('running it again changes nothing and restarts nothing');
  expect(
    sh(SERVER, 'ps -o user= -p "$(pgrep -u cardea -f "main.js start")"').trim() === 'cardea',
    'Cardea does not run as its own user',
    '',
  );
  proven('Cardea runs as a user that cannot log in', sh(SERVER, 'getent passwd cardea').trim());
  model(SERVER);
  trustLab();

  say('setting up on the page, through the tunnel');
  sh(
    HOME,
    'apt-get update -qq; apt-get install -y -qq --no-install-recommends curl ca-certificates tar libpam-systemd dbus-user-session >/dev/null 2>&1',
  );
  sh(HOME, 'ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/id_ed25519 || true');
  sh(SERVER, 'mkdir -p -m 700 /root/.ssh; cat >> /root/.ssh/authorized_keys', {
    input: sh(HOME, 'cat /root/.ssh/id_ed25519.pub'),
  });
  sh(SERVER, 'install -m 0600 -o cardea /dev/stdin /var/lib/cardea/answers.yaml', { input: ANSWERS });
  await atTerminal(SERVER, `cardea setup --answers /var/lib/cardea/answers.yaml`);
  sh(
    SERVER,
    'cd /; runuser -u cardea -- env XDG_RUNTIME_DIR=/run/user/$(id -u cardea) systemctl --user restart cardea.service',
  );
  tunnel();
  const page = await signIn();
  proven('the page opens through the printed SSH tunnel, with a sign-in code');

  const asked = page.call('public_address.set', { address: ADDRESS });
  const id = JSON.stringify(asked).match(/"id":"([^"]+)"/)?.[1];
  expect(id !== undefined, 'the address was not asked for', asked);
  const wanted = page.approve(id);
  expect(
    wanted.data?.state === 'dns_missing' && wanted.data.records[0]?.value === SERVER.ip,
    'the page did not name the DNS record',
    wanted,
  );
  writeFileSync(join(work, 'lab', 'dns.json'), JSON.stringify({ [ADDRESS]: `${NET}.99` }));
  const wrong = page.call('public_address.check');
  expect((wrong.data ?? wrong).state === 'dns_wrong', 'a record that points elsewhere was not noticed', wrong);
  writeFileSync(join(work, 'lab', 'dns.json'), JSON.stringify({ [ADDRESS]: SERVER.ip }));
  const good = await until('the public address', () => {
    const now = page.call('public_address.check');
    return (now.data ?? now).state === 'answers' ? now : Promise.reject(new Error(JSON.stringify(now)));
  });
  proven(
    'the page names the DNS record, notices a wrong one, and takes the address once it answers',
    JSON.stringify((good.data ?? good).lines),
  );

  const connected = page.phone({ company: 'twilio', keys: { ACCOUNT_SID: LAB_SID, AUTH_TOKEN: LAB_TOKEN } });
  expect(connected.connected === true, 'the phone company was not connected', connected);
  page.phone({ look: {} });
  const line = page.phone({ use: NUMBER });
  expect(line.number === NUMBER, 'the number was not taken', line);
  if (line.restart_needed) page.phone({ restart: true });
  // A new receptionist answers people only once its operator says so (never an answer of setup).
  await atTerminal(SERVER, `cardea settings set ${SLUG} response_rules.may_respond true`);
  sh(WORLD, `echo "nameserver 127.0.0.1" > /etc/resolv.conf`);
  await answered('on the new server');

  const outside = world(WORLD, 'probe', ADDRESS, SERVER.ip);
  expect(outside.leaks.length === 0, 'something answers outside that must not', outside.leaks);
  expect(outside.ping === 200 && outside.stranger === 0, 'the public address or a stranger’s name', outside);
  const { open } = outside;
  expect(
    open[22] && open[80] && open[443] && !open[8752] && !open[8753] && !open[2019] && !open[11434],
    'the open ports',
    open,
  );
  proven(
    'from outside only the phone company’s routes answer',
    `${outside.asked} requests with forged headers got nothing; open ports ${Object.keys(open).filter((port) => open[port])}; no certificate for a stranger's name`,
  );
  const operator = sh(SERVER, 'ss -Hltn "( sport = :8752 or sport = :8753 )" | awk "{print \\$4}"').trim().split('\n');
  expect(
    operator.every((one) => one.startsWith('127.0.0.1:')),
    'a listener is not on loopback',
    operator,
  );
  proven('both listeners are on loopback', operator.join(', '));

  say('restarting the server');
  podman(['stop', '-t', '180', SERVER.name]);
  podman(['start', SERVER.name]);
  await answered('after a restart of the whole server');
  const after = world(WORLD, 'probe', ADDRESS, SERVER.ip);
  expect(!after.open[8752] && !after.open[8753] && after.leaks.length === 0, 'the firewall after a restart', after);

  say('installing Cardea on the computer at home, and moving everything there');
  sh(
    HOME,
    'useradd -m -d /opt/owner -s /bin/bash owner; loginctl enable-linger owner; sleep 2; mkdir -p /opt/feed; cp /lab/cardea-* /opt/feed; mkdir /tmp/src; tar -C /tmp/src -xzf /lab/cardea-' +
      first +
      '.tar.gz; chown -R owner /tmp/src',
  );
  sh(HOME, owner('CARDEA_INSTALL_SOURCE=/tmp/src bash /tmp/src/scripts/install --no-setup --no-path 2>&1 | tail -3'));
  model(HOME);
  await atTerminal(SERVER, `cardea receptionist rename ${SLUG} "Front desk"`).catch(() =>
    sh(SERVER, `cardea receptionist rename ${SLUG} --name "Front desk"`),
  );
  const away = packed(await atTerminal(SERVER, 'cardea-server pack'));
  expect(away !== undefined, 'the packed folder was not named', '');
  await silent('once it is packed to move');
  expect(!sh(SERVER, `grep -rlaF ${LAB_TOKEN} ${away} || true`).trim(), 'a key is in the packed folder', away);
  proven('the packed folder holds no key');
  sh(HOME, 'install -d -o owner /opt/owner/moves');
  carry(`server:${away}`, '/opt/owner/moves');
  const folder = `/opt/owner/moves/${away.split('/').pop()}`;
  sh(HOME, `chown -R owner /opt/owner/moves`);
  const arrived = await atTerminal(HOME, owner(`cardea where unpack --from ${folder}`));
  const there = JSON.parse(sh(HOME, owner('cardea where show --json')));
  expect(
    there.moved === null && there.keys.some((key) => key.name === 'AUTH_TOKEN'),
    'the computer at home did not take over',
    { there, arrived },
  );
  expect(sh(HOME, owner('cardea receptionist list')).includes('Front desk'), 'the name did not travel', '');
  proven(
    'the install moved to the computer at home, with its name, and lists the keys to paste',
    there.keys.map((key) => key.name).join(', '),
  );

  say('changing it at home and moving it back to the server');
  sh(HOME, owner(`cardea receptionist rename ${SLUG} "Night desk"`));
  const back = packed(await atTerminal(HOME, owner('cardea where pack --to /opt/owner/moves')));
  expect(
    JSON.parse(sh(HOME, owner('cardea where show --json'))).moved !== null,
    'the computer at home still answers',
    '',
  );
  carry(back, 'server:/root/moves');
  await atTerminal(SERVER, `cardea-server unpack /root/moves/${back.split('/').pop()}`);
  const here = JSON.parse(sh(SERVER, 'cardea where show --json'));
  expect(here.moved === null && here.held.length === 0 && here.keys.length === 0, 'the server did not take over', here);
  expect(sh(SERVER, 'cardea receptionist list').includes('Night desk'), 'the change made at home did not travel', '');
  await answered('after moving the install over to the server');

  say('updating the server from a signed feed');
  // The box stands for a whole server; an update rightly refuses to replace the image of a container.
  const pid = podman(['inspect', '-f', '{{.State.Pid}}', SERVER.name]).trim();
  const inside = ['nsenter', '--mount', '--pid', '--root', '--wd=/', '--target', pid];
  podman(['unshare', ...inside, 'umount', '/run/.containerenv']);
  sh(SERVER, 'rm -f /run/.containerenv');
  sh(SERVER, 'install -d /opt/feed; cp /lab/cardea-* /opt/feed');
  await atTerminal(SERVER, 'cardea update source folder:/opt/feed');
  const updated = await atTerminal(SERVER, 'cardea update apply --yes');
  expect(sh(SERVER, 'cardea --version').includes(second), 'the update was not installed', updated);
  await answered(`after the update to ${second}`);

  say('bringing the page over WireGuard');
  sh(HOME, 'pkill -x ssh || true; apt-get install -y -qq --no-install-recommends wireguard-tools >/dev/null 2>&1');
  const [secret, key] = sh(HOME, 'umask 077; wg genkey | tee /root/wg.key; wg pubkey < /root/wg.key')
    .trim()
    .split('\n');
  const wireguard = sh(SERVER, `bash /lab/install-server --wireguard-peer ${key} 2>&1`);
  // The device's configuration as printed, with the key that never left the device.
  const device = /\[Interface\][\s\S]*PersistentKeepalive = 25/.exec(wireguard)?.[0].replaceAll(/^ +/gm, '');
  const address = /then open (http:\S+)\/ui\//.exec(wireguard)?.[1];
  expect(device !== undefined && address !== undefined, 'the WireGuard configuration was not printed', wireguard);
  sh(HOME, 'install -m 0600 /dev/stdin /etc/wireguard/cardea.conf; wg-quick up cardea 2>&1', {
    input: device.replace(/^PrivateKey = .*$/m, `PrivateKey = ${secret}`),
  });
  await until('the page over WireGuard', () =>
    sh(HOME, `curl -fsS --max-time 5 ${address}/ui/ | grep -qi '<title' && echo there`).includes('there'),
  );
  const pair = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(await atTerminal(SERVER, 'cardea ui pair'))?.[1];
  expect(world(HOME, 'page', `${address}/`, pair).status === 200, 'the page refused the code over WireGuard', '');
  const still = world(WORLD, 'probe', ADDRESS, SERVER.ip);
  expect(!still.open[8752] && still.leaks.length === 0, 'WireGuard opened something to the outside', still);
  sh(HOME, 'wg-quick down cardea 2>&1');
  proven('the page opens over WireGuard with the printed configuration, and still not from outside');

  say('moving home for good, and uninstalling');
  const last = packed(await atTerminal(SERVER, 'cardea-server pack'));
  carry(`server:${last}`, '/opt/owner/moves');
  sh(HOME, 'chown -R owner /opt/owner/moves');
  // An older Cardea refuses what a newer one wrote only when the databases differ; these two are the same.
  await atTerminal(HOME, owner(`cardea where unpack --from /opt/owner/moves/${last.split('/').pop()}`));
  expect(
    JSON.parse(sh(HOME, owner('cardea where show --json'))).moved === null,
    'the computer at home did not take over',
    '',
  );
  await silent('after moving back');
  proven('moved back: the computer at home is the install again');

  sh(SERVER, 'cardea-server uninstall 2>&1');
  const left = sh(
    SERVER,
    'command -v cardea cardea-server || true; systemctl list-units --all --plain --no-legend "cardea*" || true; ss -Hltn "( sport = :80 or sport = :443 or sport = :8752 )"; nft list tables; ls /etc/cardea /usr/local/lib/cardea-server 2>/dev/null || true',
  ).trim();
  expect(left === '', 'the uninstall left something running', left);
  expect(sh(SERVER, 'ls /var/lib/cardea/home').includes('instance.db'), 'the uninstall did not keep the data', '');
  proven('the uninstall leaves nothing but the data');
  sh(SERVER, `${install} 2>&1`);
  expect(sh(SERVER, 'cardea receptionist list').includes(SLUG), 'installing again did not find the data', '');
  proven('installing again picks the data up');
  sh(SERVER, 'echo delete | cardea-server uninstall --delete-data 2>&1');
  expect(
    sh(
      SERVER,
      'ls -d /var/lib/cardea /var/lib/cardea-web 2>/dev/null || true; getent passwd cardea cardea-web || true',
    ).trim() === '',
    'data is left',
    '',
  );
  proven('uninstall --delete-data leaves nothing');
}

let failed;
try {
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  await rehearse();
} catch (error) {
  failed = error;
  say(`FAILED: ${error.message}`);
}
if (!args.includes('--keep')) {
  for (const box of [WORLD, SERVER, HOME]) podman(['rm', '-f', '-t', '2', box.name]);
  podman(['network', 'rm', NETWORK]);
  rmSync(work, { recursive: true, force: true });
}
say(`${results.length} points proven on Debian ${debian}${failed ? '; it did not finish' : ''} (caller ${CALLER})`);
process.exit(failed ? 1 : 0);
