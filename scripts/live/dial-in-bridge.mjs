#!/usr/bin/env node
// A conference bridge of your own for the live check `meeting-dial-in-plivo` (PANT-4256, docs/testing/dial-in-plivo.md):
// what a meeting service does on its phone number, in Plivo XML, so Cardea can be tried without anybody else's meeting.
//
//   a prompt for the meeting id, one for the passcode, "please wait for the host" when asked for, then a conference in
//   which two voices (Plivo's own, a woman's and a man's) talk for ten minutes.
//
// It listens on this machine only and calls nobody. Plivo reaches it through an address you give the application of a
// second number of yours. Its log says which step a call is at, never a number or a digit that was pressed.
//
// Usage: node scripts/live/dial-in-bridge.mjs --base <https address that reaches this program>
//          [--port 8799] [--id 0000000000] [--code 4815162342] [--host-after <seconds>] [--quiet-from <minute>]
//          [--minutes 10] [--auth <file with the auth id on line 1 and the auth token on line 2>]
//   --host-after  the bridge says to wait for the host, and lets everybody in after so long
//   --quiet-from  nobody speaks from that minute on
//   --auth        needed for the two voices; without it the conference is silent
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    port: { type: 'string', default: '8799' },
    id: { type: 'string', default: '0000000000' },
    code: { type: 'string', default: '4815162342' },
    'host-after': { type: 'string', default: '0' },
    'quiet-from': { type: 'string', default: '999' },
    minutes: { type: 'string', default: '10' },
    auth: { type: 'string' },
  },
});
const say = (line) => process.stdout.write(`test bridge: ${line}\n`);
const base = values.base?.replace(/\/+$/, '');
if (!base?.startsWith('https://')) {
  say('give --base, the https address that reaches this program');
  process.exit(1);
}
const [authId, authToken] = values.auth === undefined ? [] : readFileSync(values.auth, 'utf8').split(/\r?\n/);
/** Nobody guesses the address, so only who was given it is answered. */
const secret = randomBytes(12).toString('hex');
const room = `cardea-test-${secret.slice(0, 8)}`;
const hostAfter = Number(values['host-after']);

/** What the two voices say, one after the other; the numbers make it easy to see what is missing in the notes. */
const LINES = [
  ['WOMAN', 'Good morning. This is remark {n}. We are looking at the example plan for the reading room.'],
  ['MAN', 'Remark {n}. I will order the shelves by Thursday, and you ask the carpenter about the door.'],
  ['WOMAN', 'Remark {n}. We decided to open on the first of March and not before.'],
  ['MAN', 'Remark {n}. The lamps are still open. Somebody has to compare two offers.'],
];

const xml = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<Response>${body}</Response>`;
const url = (step) => `${base}/${secret}/${step}`;
const speak = (line) => `<Speak>${line}</Speak>`;
const ask = (step, line) =>
  `<GetDigits action="${url(step)}" method="POST" numDigits="20" finishOnKey="#" timeout="10" digitTimeout="6" retries="2">` +
  `${speak(line)}</GetDigits>${speak('Goodbye.')}<Hangup/>`;
const enter = () =>
  `<Conference callbackUrl="${url('member')}" callbackMethod="POST" stayAlone="true" enterSound="beep:1">${room}</Conference>`;

const steps = {
  answer: () => ask('id', 'Welcome to the conference. Please enter your meeting ID followed by pound.'),
  id: (form) =>
    form.get('Digits') === values.id
      ? ask('code', 'Please enter the meeting passcode followed by pound.')
      : ask('id', 'The meeting ID you entered is not valid. Please enter your meeting ID followed by pound.'),
  code(form) {
    if (form.get('Digits') !== values.code)
      return ask('code', 'The passcode you entered is not valid. Please enter the meeting passcode followed by pound.');
    if (hostAfter === 0) return `${speak('You are in the meeting now.')}${enter()}`;
    return (
      `${speak('Please wait for the host to start this meeting.')}<Wait length="${hostAfter}"/>` +
      `${speak('The host has joined.')}${enter()}`
    );
  },
  member(form) {
    if (form.get('ConferenceAction') === 'enter') void talk(form.get('ConferenceMemberID') ?? '');
    if (form.get('ConferenceAction') === 'exit') gone.add(form.get('ConferenceMemberID') ?? '');
    return '';
  },
};

const gone = new Set();
/** The two voices speak to the member that came in, a line every twelve seconds. */
async function talk(member) {
  if (!/^\d+$/.test(member)) return;
  if (!authId || !authToken) return say('somebody is in the conference; no --auth, so nobody speaks');
  const began = Date.now();
  for (let n = 1; !gone.has(member); n += 1) {
    // The first half minute belongs to whoever came in: they say who they are.
    await new Promise((resolve) => setTimeout(resolve, n === 1 ? 30_000 : 12_000));
    const minute = (Date.now() - began) / 60_000;
    if (minute >= Number(values.minutes)) break;
    if (minute >= Number(values['quiet-from']) || gone.has(member)) continue;
    const [voice, line] = LINES[(n - 1) % LINES.length];
    const answer = await fetch(
      `https://api.plivo.com/v1/Account/${encodeURIComponent(authId)}/Conference/${room}/Member/${member}/Speak/`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: line.replace('{n}', String(n)), voice, language: 'en-US' }),
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => undefined);
    say(`remark ${n} ${answer?.ok ? 'said' : 'was not taken'}`);
  }
  say('the two voices are done');
}

const server = createServer(async (req, res) => {
  const [, given, step] = new URL(req.url ?? '/', base).pathname.split('/');
  if (req.method !== 'POST' || given !== secret || !Object.hasOwn(steps, step ?? '')) {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16_384) return req.destroy();
  }
  say(`step ${step}`);
  res.writeHead(200, { 'content-type': 'application/xml' }).end(xml(steps[step](new URLSearchParams(body))));
});
server.listen(Number(values.port), '127.0.0.1', () => {
  say(`answer address for the Plivo application (POST): ${url('answer')}`);
  say(`the digits for Cardea: ${values.id}#,,${values.code}#`);
});
