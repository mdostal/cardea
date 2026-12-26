// The outside world of scripts/server-rehearsal.mjs (PANT-2886), run inside its containers. Nothing here is a real
// provider: names end in .example, numbers are fictional, and the certificates come from an authority made there.
//
//   serve <dir>            the phone company's REST API over https, and a DNS server that knows the lab's names
//   llm                    a model server on loopback that answers every turn with one scripted decision
//   call <number>          rings the number as the phone company does: the address it was given, signed, over https,
//                          then the speech socket; prints what was said as JSON
//   probe <name> <ip>      asks for everything that must not be there from outside, with forged headers
//   page <base> <code>     signs in to the operator page with a pairing code and prints the session
import { createHmac } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { getServers } from 'node:dns';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTlsServer, request } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';

export const NUMBER = '+14155550101';
export const CALLER = '+14155550123';
export const REPLY = 'Thank you. I will pass your message on to the studio.';
const CONTROL = 9000;

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

function carrierApi(state) {
  const record = () => ({
    sid: 'PN1',
    phone_number: NUMBER,
    friendly_name: NUMBER,
    voice_url: state.voiceUrl,
    voice_method: 'POST',
    status_callback: '',
    status_callback_method: 'POST',
    capabilities: { voice: true, sms: true, mms: false, fax: false },
  });
  return async (req, res) => {
    const { pathname } = new URL(req.url, 'https://carrier.example');
    const data = new URLSearchParams(await readBody(req));
    const right = `Basic ${Buffer.from(`${state.sid}:${state.token}`).toString('base64')}`;
    if (req.headers.authorization !== right) return json(res, 401, { code: 20003, message: 'Authenticate' });
    if (/^\/2010-04-01\/Accounts\/[^/]+\.json$/.test(pathname)) {
      return json(res, 200, { sid: state.sid, friendly_name: 'Rehearsal', type: 'Full', status: 'active' });
    }
    if (pathname.startsWith('/v1/PhoneNumbers/Countries/')) {
      return json(res, 200, {
        country: 'Example',
        iso_country: 'US',
        phone_number_prices: [{ number_type: 'local', base_price: '1.15', current_price: '1.15' }],
        price_unit: 'usd',
      });
    }
    if (pathname.endsWith('/IncomingPhoneNumbers.json') && req.method === 'GET') {
      return json(res, 200, { incoming_phone_numbers: [record()], next_page_uri: null, page: 0, page_size: 50 });
    }
    if (/\/IncomingPhoneNumbers\/PN1\.json$/.test(pathname)) {
      if (req.method === 'POST' && data.has('VoiceUrl')) state.voiceUrl = data.get('VoiceUrl');
      return json(res, 200, record());
    }
    if (/\/AvailablePhoneNumbers\//.test(pathname)) return json(res, 200, { available_phone_numbers: [] });
    if (/\/Recordings/.test(pathname)) return json(res, 201, { sid: 'RE1', status: 'in-progress' });
    if (/\/Calls\//.test(pathname)) return json(res, 200, { sid: 'CA1', status: 'in-progress' });
    json(res, 404, { code: 20404, message: 'not found' });
  };
}

/** Answers A questions for the names in `dns.json` and passes every other question on. */
function nameServer(dir) {
  const upstream = getServers().find((one) => /^[\d.]+$/.test(one)) ?? '9.9.9.9';
  const server = createSocket('udp4');
  server.on('message', (query, from) => {
    const names = existsSync(join(dir, 'dns.json')) ? JSON.parse(readFileSync(join(dir, 'dns.json'), 'utf8')) : {};
    const labels = [];
    let at = 12;
    while (query[at]) {
      labels.push(query.toString('latin1', at + 1, at + 1 + query[at]));
      at += 1 + query[at];
    }
    const name = labels.join('.').toLowerCase();
    if (!name.endsWith('.example')) {
      const ask = createSocket('udp4');
      const timer = setTimeout(() => ask.close(), 5000);
      ask.on('message', (answer) => {
        clearTimeout(timer);
        server.send(answer, from.port, from.address);
        ask.close();
      });
      ask.send(query, 53, upstream);
      return;
    }
    const question = query.subarray(12, at + 5);
    const ip = query.readUInt16BE(at + 1) === 1 ? names[name] : undefined;
    const head = Buffer.alloc(12);
    query.copy(head, 0, 0, 2);
    head.writeUInt16BE(ip || names[name] ? 0x8180 : 0x8183, 2);
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(ip ? 1 : 0, 6);
    const answer = ip
      ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, ...ip.split('.').map(Number)])
      : Buffer.alloc(0);
    server.send(Buffer.concat([head, question, answer]), from.port, from.address);
  });
  server.bind(53, '0.0.0.0');
}

function serve(dir) {
  const state = { sid: process.env.LAB_SID, token: process.env.LAB_TOKEN, voiceUrl: '' };
  createTlsServer(
    { key: readFileSync(join(dir, 'carrier.key')), cert: readFileSync(join(dir, 'carrier.crt')) },
    (q, s) => carrierApi(state)(q, s).catch(() => s.destroy()),
  ).listen(443, '0.0.0.0');
  createServer((_req, res) => json(res, 200, { voiceUrl: state.voiceUrl })).listen(CONTROL, '127.0.0.1');
  nameServer(dir);
}

function llm() {
  createServer(async (req, res) => {
    const body = await readBody(req);
    if (req.method === 'GET') return json(res, 200, { object: 'list', data: [{ id: 'rehearsal', object: 'model' }] });
    const fields = JSON.parse(body).response_format?.json_schema?.schema.properties;
    let content = 'ok';
    if (fields?.summary !== undefined) content = JSON.stringify({ summary: 'A rehearsal caller left a message.' });
    else if (fields?.changes !== undefined) content = JSON.stringify({ changes: [] });
    else if (fields !== undefined) {
      const message = { callerName: 'Riley Sample', reason: 'a rehearsal' };
      content = JSON.stringify({
        say: REPLY,
        action: { type: 'take_message', message },
        facts: { name: 'Riley Sample', reason: 'a rehearsal' },
        ...(fields.pitch === undefined ? {} : { pitch: false }),
        ...(fields.brings === undefined ? {} : { brings: 'work' }),
      });
    }
    json(res, 200, {
      id: 'chatcmpl-rehearsal',
      object: 'chat.completion',
      created: 1767225600,
      model: 'rehearsal',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }).listen(11434, '127.0.0.1');
}

const signed = (url, params) =>
  createHmac('sha1', process.env.LAB_TOKEN)
    .update(
      url +
        Object.keys(params)
          .sort()
          .map((key) => key + params[key])
          .join(''),
    )
    .digest('base64');

const attribute = (xml, element, name) =>
  new RegExp(`<${element}[^>]*\\s${name}="([^"]*)"`).exec(xml)?.[1]?.replace(/&amp;/g, '&');

async function call(number) {
  const { voiceUrl } = await (await fetch(`http://127.0.0.1:${CONTROL}/`)).json();
  if (!voiceUrl) return { status: 0, why: 'the number points nowhere' };
  const callSid = `CA${Date.now()}`;
  const params = {
    CallSid: callSid,
    AccountSid: process.env.LAB_SID,
    From: CALLER,
    To: number,
    CallStatus: 'ringing',
    Direction: 'inbound',
    ApiVersion: '2010-04-01',
  };
  const post = (signature) =>
    fetch(voiceUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-twilio-signature': signature },
      body: new URLSearchParams(params),
    });
  const unsigned = (await post('bm90IGEgc2lnbmF0dXJl')).status;
  const answer = await post(signed(voiceUrl, params));
  const twiml = await answer.text();
  const relayUrl = attribute(twiml, 'ConversationRelay', 'url');
  if (answer.status !== 200 || relayUrl === undefined) return { voiceUrl, unsigned, status: answer.status };
  const custom = Object.fromEntries(
    [...twiml.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"/g)].map((match) => [match[1], match[2]]),
  );
  const greeting = attribute(twiml, 'ConversationRelay', 'welcomeGreeting') ?? null;
  const said = [];
  const socket = new WebSocket(relayUrl, { headers: { 'x-twilio-signature': signed(relayUrl, {}) } });
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no reply; heard ${JSON.stringify(said)}`)), 40_000);
    socket.onerror = () => fail(new Error('the speech socket was refused'));
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          type: 'setup',
          sessionId: callSid,
          accountSid: process.env.LAB_SID,
          callSid,
          from: CALLER,
          to: number,
          direction: 'inbound',
          customParameters: custom,
        }),
      );
      setTimeout(
        () =>
          socket.send(
            JSON.stringify({
              type: 'prompt',
              voicePrompt: 'Hello, this is Riley Sample. Please pass on that I called.',
              lang: 'en-US',
              last: true,
            }),
          ),
        1500,
      );
    };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === 'text') said.push(message.token);
      if (said.join('').includes(REPLY)) {
        clearTimeout(timer);
        done();
      }
    };
  });
  socket.close();
  return { voiceUrl, unsigned, status: answer.status, greeting, said: said.join('') };
}

const OUTSIDE = [
  '/',
  '/ui/',
  '/api/v1/status',
  '/api/v1/operations/status',
  '/api/v1/ui/session',
  '/api/v1/events/stream',
  '/mcp',
  '/health',
  '/_cardea/certificate?domain=x.example',
  '/_cardea/operator-address/x',
  '/metrics',
  '/config/',
  '/hooks/',
  '/hooks/none/voice',
  '/hooks/../api/v1/status',
  '/hooks/%2e%2e/api/v1/status',
  '/hooks/..%2fapi/v1/status',
  '//api/v1/status',
  '/_cardea/ping/../../health',
];
const FORGED = [
  {},
  { host: '127.0.0.1:8752' },
  { host: 'localhost:8752' },
  { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' },
  { 'x-forwarded-host': '127.0.0.1:8752', 'x-forwarded-proto': 'http', 'x-forwarded-port': '8752' },
  { forwarded: 'for=127.0.0.1;host=127.0.0.1:8752;proto=http' },
  { 'x-original-url': '/api/v1/status', 'x-rewrite-url': '/api/v1/status' },
];

const opens = (host, port) =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 3000 });
    const end = (answer) => {
      socket.destroy();
      done(answer);
    };
    socket.on('connect', () => end(true));
    socket.on('error', () => end(false));
    socket.on('timeout', () => end(false));
  });

async function probe(name, ip) {
  const ask = (method, path, headers, servername = name) =>
    new Promise((done) => {
      const sent = request(
        { host: ip, servername, method, path, headers: { host: name, ...headers }, timeout: 10_000 },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () =>
            done({ status: res.statusCode, body: Buffer.concat(chunks).toString(), headers: Object.keys(res.headers) }),
          );
        },
      );
      sent.on('error', (error) => done({ status: 0, body: error.code ?? error.message, headers: [] }));
      sent.on('timeout', () => sent.destroy(new Error('timeout')));
      sent.end();
    });
  const leaks = [];
  let asked = 0;
  for (const headers of FORGED) {
    for (const path of OUTSIDE) {
      for (const method of ['GET', 'POST']) {
        const { status, body, headers: got } = await ask(method, path, headers);
        asked += 1;
        if (![404, 400, 308].includes(status) || /cardea|version|receptionist/i.test(body) || got.includes('server')) {
          leaks.push({ method, path, headers, status, body: body.slice(0, 80) });
        }
      }
    }
  }
  const ping = await ask('GET', '/_cardea/ping', {});
  const stranger = await ask('GET', '/_cardea/ping', { host: 'stranger.example' }, 'stranger.example');
  const open = {};
  for (const port of [22, 80, 443, 8752, 8753, 2019, 11434]) open[port] = await opens(ip, port);
  return { asked, leaks, ping: ping.status, stranger: stranger.status, open };
}

async function page(base, code) {
  const origin = new URL(base).origin;
  const answer = await fetch(`${origin}/api/v1/ui/session`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ code, device: 'Rehearsal' }),
  });
  return { status: answer.status, ...(await answer.json()) };
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'serve') serve(...rest);
  else if (command === 'llm') llm();
  else {
    const run = { call, probe, page }[command];
    if (run === undefined) process.exit(2);
    run(...rest).then(
      (answer) => {
        process.stdout.write(`${JSON.stringify(answer)}\n`);
        process.exit(0);
      },
      (error) => {
        process.stderr.write(`${error.message}\n`);
        process.exit(1);
      },
    );
  }
}
