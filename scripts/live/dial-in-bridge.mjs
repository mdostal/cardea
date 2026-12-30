#!/usr/bin/env node
// A conference bridge of your own for the live check `meeting-dial-in-plivo` (PANT-4256, docs/testing/dial-in-plivo.md):
// what a meeting service does on its phone number, in Plivo XML, so Cardea can be tried without anybody else's meeting.
//
//   a prompt for the meeting id, one for the passcode, "please wait for the host" when asked for, then a conference in
//   which two voices (Plivo's own, a woman's and a man's) talk for ten minutes. A voice can call the receptionist by
//   its name and ask everybody to stop recording, so no third call is needed for that. At the end it says that the
//   host has ended the meeting, ends the conference, and says how many calls the account still has up.
//
// It listens on this machine only and calls nobody. Plivo reaches it through an address you give the application of a
// second number of yours. Its log says which step a call is at, never a number or a digit that was pressed.
// Both sides of the meeting are calls on that account: whoever rings one of its lines may be turned away meanwhile.
//
// Usage: node scripts/live/dial-in-bridge.mjs --base <https address that reaches this program>
//          [--port 8799] [--id 0000000000] [--code 4815162342] [--host-after <seconds>] [--quiet-from <minute>]
//          [--minutes 10] [--name <what the receptionist is called>] [--stop-at <minute>]
//          [--auth <file with the auth id on line 1 and the auth token on line 2>]
//        node scripts/live/dial-in-bridge.mjs --calls --auth <file>
//   --name        after the third remark, and once more near the end, a voice asks it something by this name
//   --stop-at     a voice asks to stop recording at that minute; what is said after it must not be kept
//   --host-after  the bridge says to wait for the host, and lets everybody in after so long
//   --quiet-from  nobody speaks from that minute on
//   --auth        needed for the voices and for ending the conference; without it the conference is silent
//   --calls       only says how many calls the account has up now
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
    name: { type: 'string' },
    'stop-at': { type: 'string', default: '999' },
    auth: { type: 'string' },
    calls: { type: 'boolean', default: false },
  },
});
const say = (line) => process.stdout.write(`test bridge: ${line}\n`);
const [authId, authToken] = values.auth === undefined ? [] : readFileSync(values.auth, 'utf8').split(/\r?\n/);
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** One request to the account; undefined when it did not answer. */
const plivo = (method, path, body) =>
  fetch(`https://api.plivo.com/v1/Account/${encodeURIComponent(authId)}/${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);

/** Says how many calls the account has up, on all its lines; never which. */
async function callsUp() {
  const answer = await plivo('GET', 'Call/?status=live');
  const calls = answer?.ok ? (await answer.json().catch(() => undefined))?.calls : undefined;
  if (Array.isArray(calls)) say(`the account has ${calls.length} call(s) up now`);
  else say('the account did not say how many calls are up: look in the Plivo console');
}

if (values.calls) {
  if (!authId || !authToken) say('--calls needs --auth');
  else await callsUp();
  process.exit(authId && authToken ? 0 : 1);
}
const base = values.base?.replace(/\/+$/, '');
if (!base?.startsWith('https://')) {
  say('give --base, the https address that reaches this program');
  process.exit(1);
}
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
// The second question of a call differs: an assistant turns down one it was just asked.
let asked = 0;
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
  const minute = () => (Date.now() - began) / 60_000;
  const minutes = Number(values.minutes);
  const speakTo = async (what, text, voice) => {
    if (gone.has(member)) return;
    const answer = await plivo('POST', `Conference/${room}/Member/${member}/Speak/`, {
      text,
      voice,
      language: 'en-US',
    });
    say(`${what} ${answer?.ok ? 'said' : 'was not taken'}`);
  };
  /** The minutes at which it is called by its name: early on, and once more near the end. */
  const calling = values.name === undefined ? [] : [1.2, Math.min(minutes, Number(values['stop-at'])) - 1];
  let stopped = false;
  // The first half minute belongs to whoever came in: they say who they are.
  await wait(30);
  for (let n = 1; !gone.has(member) && minute() < minutes; n += 1) {
    if (!stopped && minute() >= Number(values['stop-at'])) {
      stopped = true;
      await speakTo('the request to stop recording', 'Please stop recording.', 'WOMAN');
      await wait(20);
      await speakTo('the remark that must not be kept', 'The green curtain was never ordered.', 'MAN');
    } else if (calling.length > 0 && minute() >= calling[0]) {
      calling.shift();
      asked += 1;
      const question = asked === 1 ? 'can you hear us?' : 'who is ordering the shelves?';
      await speakTo('its name', `${values.name}, ${question} Please answer in one short sentence.`, 'WOMAN');
      // Time for the answer, so nothing talks over it.
      await wait(15);
    } else if (minute() < Number(values['quiet-from'])) {
      const [voice, line] = LINES[(n - 1) % LINES.length];
      await speakTo(`remark ${n}`, line.replace('{n}', String(n)), voice);
    }
    await wait(12);
  }
  if (gone.has(member)) return say('whoever came in has left');
  await speakTo('the end', 'The host has ended this meeting.', 'WOMAN');
  // It hears the sentence, then waits ten quiet seconds before it hangs up.
  for (let s = 0; s < 30 && !gone.has(member); s += 5) await wait(5);
  // It should have left by itself; if not, this ends its call, so nothing stays up and costs money.
  if (!gone.has(member)) {
    say('it is still in: the bridge ends the conference');
    const ended = await plivo('DELETE', `Conference/${room}/`);
    if (!ended?.ok) say('the conference could not be ended: end its calls in the Plivo console');
  }
  await wait(10);
  await callsUp();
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
  if (authId && authToken) void callsUp();
});
