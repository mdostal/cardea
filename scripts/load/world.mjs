// The outside world of the load test (PANT-4297), in a process of its own so that measuring never delays the sound:
// stand-ins for the phone company's REST API, the listening service, the text model and the voice, and the callers.
// Everything listens on 127.0.0.1 only. The installs under test reach it through the test pack
// (docs/testing/test-pack.md), which refuses every other address, so nothing is dialled and no model is paid for.
//
// The parent talks to it over Node's process channel:
//   { do: 'install', id, token, number, publicPort }    a new account and number
//   { do: 'voice', id }                                 answers with the address the number was bound to, or null
//   { do: 'call', key, id }                             places a call and keeps talking until it is told to stop
//   { do: 'settled' }                                   answers whether every call had its first answer
//   { do: 'mark' }                                      forgets what was measured so far; the window starts now
//   { do: 'read' }                                      answers with every turn, gap and lost call since the mark
//   { do: 'hangup' }                                    ends every call
import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { FRAME_MS, GAP_MS, holesOf, PUBLIC_URL, STAND_IN } from './figures.mjs';

const FRAME_BYTES = 160; // 20 ms of 8 kHz mu-law
const SPEECH_FRAMES = 50; // The caller speaks for a second.
/** How much silence the listening service waits for before it calls a sentence finished. */
const HUSH_FRAMES = STAND_IN.hearMs / FRAME_MS;
const REPLY_MS = 2400;
const NO_ANSWER_MS = 10_000;
const PAUSE_MS = 500;
const GREETING_MS = 15_000;

const tone = (rate, ms) => {
  const pcm = Buffer.alloc(Math.round((rate * ms) / 1000) * 2);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  return pcm;
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A loud square wave in mu-law (0x10 and 0x90 are the same loud sample, up and down), and mu-law silence.
const SPEECH = Buffer.from(Array.from({ length: FRAME_BYTES }, (_, i) => (i % 16 < 8 ? 0x10 : 0x90))).toString(
  'base64',
);
const SILENCE = Buffer.alloc(FRAME_BYTES, 0xff).toString('base64');
const REPLY_PCM = tone(24_000, REPLY_MS);
/** 200 ms of that sound. */
const PIECE_BYTES = 24_000 * 2 * 0.2;
const REPLY_BYTES = REPLY_MS * 8;
const mix = (starts, ends) => ends.flatMap((end) => starts.map((start) => `${start} ${end}`));
// Every line differs: Cardea ends a call that goes round in circles. The replies are statements, because a
// question may be held back by the screening.
const REPLIES = mix(
  ['Thank you,', 'That is clear,', 'Good to know,', 'I understand,', 'All right,'],
  [
    'I have written that down.',
    'the team will read this.',
    'it is part of your message.',
    'the office will hear of it.',
  ],
);
const LINES = mix(
  [
    'My name is Riley Sample and',
    'As I said to a colleague,',
    'To give you an idea,',
    'One more thing,',
    'Besides that,',
  ],
  [
    'we print books in the spring.',
    'our garden project needs a drawing.',
    'the example bakery wants a new sign.',
    'the train station asked for a map.',
  ],
);

const accounts = new Map();
const calls = new Map();
/** Requests the stand-ins had no answer for: a sign that Cardea changed, reported with the result. */
const unknown = new Set();

// ---- The phone company's REST API, the text model and the speech service ------------------------

function plivo(account, path, method, body) {
  const { number } = account;
  if (path === 'Call/' && method === 'GET') return { objects: [] };
  // The record of a call exists only once it is over; until then the real one answers 404 too.
  if (/^Call\/[-0-9a-f]+\/$/.test(path)) return null;
  if (path === '') return { account_type: 'standard' };
  if (path === 'PhoneNumber/') return { objects: [{ number, voice_enabled: true, monthly_rental_rate: '0.50' }] };
  if (path === 'Number/') return { objects: account.bought ? [{ number }] : [] };
  if (path === `PhoneNumber/${number}/`) {
    account.bought = true;
    return { status: 'fulfilled' };
  }
  if (path === `Number/${number}/`) {
    if (body.app_id === '123') account.attached = true;
    return { application: account.attached ? '/v1/Account/account/Application/123/' : null };
  }
  if (path === 'Application/' || path === 'Application/123/') {
    if (method === 'POST') account.app = { ...account.app, ...body };
    return { ...account.app, app_id: '123' };
  }
}

let said = 0;
/** The smallest value a JSON schema takes; what the receptionist says is the next of the fixed sentences. */
function valueFor(schema, name) {
  if (name === 'say') return REPLIES[said++ % REPLIES.length];
  const choices = schema.anyOf ?? schema.oneOf;
  if (choices) return choices.some((one) => one.type === 'null') ? null : valueFor(choices[0], name);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum.includes(null) ? null : schema.enum[0];
  const types = [schema.type].flat();
  if (types.includes('null')) return null;
  if (types.includes('object')) {
    const required = schema.required ?? [];
    return Object.fromEntries(required.map((key) => [key, valueFor(schema.properties?.[key] ?? {}, key)]));
  }
  if (types.includes('array')) return [];
  if (types.includes('boolean')) return false;
  if (types.includes('number') || types.includes('integer')) return schema.minimum ?? 0;
  return 'Noted.';
}

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const url = new URL(req.url, 'http://world');
  const json = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(value));
  };
  let body = {};
  try {
    body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  } catch {
    // A form or nothing.
  }
  const account = url.pathname.match(/^\/v1\/Account\/([^/]+)\/(.*)$/);
  if (account && accounts.has(account[1])) {
    const answer = plivo(accounts.get(account[1]), account[2], req.method, body);
    if (answer !== undefined) return json(answer === null ? 404 : 200, answer ?? { error: 'not found' });
  }
  if (url.pathname.endsWith('/chat/completions')) {
    const schema = body.response_format?.json_schema?.schema;
    const content = schema ? JSON.stringify(valueFor(schema)) : 'ok';
    await pause(STAND_IN.thinkMs);
    const id = { id: 'chatcmpl-load', created: 1767225600, model: body.model };
    const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
    if (body.stream !== true) {
      const choices = [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }];
      return json(200, { ...id, object: 'chat.completion', choices, usage });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
    const chunk = (delta, end) => {
      const choices = [{ index: 0, delta, finish_reason: end ?? null }];
      res.write(
        `data: ${JSON.stringify({ ...id, object: 'chat.completion.chunk', choices, ...(end ? { usage } : {}) })}\n\n`,
      );
    };
    chunk({ role: 'assistant', content });
    chunk({}, 'stop');
    return res.end('data: [DONE]\n\n');
  }
  if (url.pathname === '/v1/speak') {
    // As a real voice does, the sound is made faster than it plays: 200 ms of it every 50 ms.
    await pause(STAND_IN.speakMs);
    res.writeHead(200, { 'content-type': 'application/octet-stream', connection: 'close' });
    for (let at = 0; at < REPLY_PCM.length && !res.destroyed; at += PIECE_BYTES) {
      res.write(REPLY_PCM.subarray(at, at + PIECE_BYTES));
      await pause(50);
    }
    return res.end();
  }
  unknown.add(`${req.method} ${url.pathname.replace(/[^/]*\d{4,}[^/]*/g, '…')}`);
  json(404, { error: 'no stand-in for this' });
});

// ---- The listening service: hears a second of tone, waits for the silence, writes down a sentence ----

const ears = new WebSocketServer({ server });
/** What each open listening stream got since the mark: how many frames, and the pauses between them. */
const streams = new Set();
ears.on('connection', (socket) => {
  const stream = { frames: 0, gaps: [], last: undefined };
  streams.add(stream);
  let speaking = false;
  let quiet = 0;
  let line = 0;
  const send = (text, last) =>
    socket.readyState === WebSocket.OPEN &&
    socket.send(
      JSON.stringify({
        type: 'Results',
        is_final: last,
        speech_final: last,
        channel: { alternatives: [{ transcript: text }] },
      }),
    );
  socket.on('error', () => {});
  socket.on('close', () => {
    stream.closed = true;
  });
  socket.on('message', (bytes, binary) => {
    if (!binary) return;
    const now = performance.now();
    if (stream.last !== undefined && now - stream.last > GAP_MS) stream.gaps.push(now - stream.last);
    stream.last = now;
    stream.frames += Math.round(bytes.length / FRAME_BYTES);
    if (bytes[0] !== 0xff) {
      if (!speaking) send(LINES[line % LINES.length].split(' ')[0], false);
      speaking = true;
      quiet = 0;
    } else if (speaking && ++quiet >= HUSH_FRAMES) {
      speaking = false;
      quiet = 0;
      send(LINES[line++ % LINES.length], true);
    }
  });
});

// ---- The callers ----------------------------------------------------------------------------------

const signed = (token, text, nonce) => ({
  'x-plivo-signature-v3-nonce': nonce,
  'x-plivo-signature-v3': createHmac('sha256', token).update(`${text}.${nonce}`).digest('base64'),
});

async function post(account, path, form) {
  const params = new URLSearchParams(form);
  params.sort();
  const response = await fetch(`http://127.0.0.1:${account.publicPort}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      host: new URL(PUBLIC_URL).host,
      ...signed(account.token, `${PUBLIC_URL}${path}?${[...params].flat().join('')}`, randomUUID()),
    },
    body: params.toString(),
  });
  return { status: response.status, body: await response.text() };
}

/** Places a call that goes on until `hangup`. One that is refused is a finding of the test, not a failure of it. */
async function placeCall(key, accountId) {
  const call = { key, turns: [], holes: [], lateSends: 0, answered: 0, ended: false, asked: false };
  calls.set(key, call);
  try {
    await converse(call, accounts.get(accountId));
  } catch (error) {
    call.ended = true;
    call.problem = error.message;
  }
}

async function converse(call, account) {
  const placed = performance.now();
  const id = randomUUID();
  const voicePath = new URL(account.app.answer_url).pathname;
  const from = `1415555${String(1000 + calls.size).slice(-4)}`;
  const answer = await post(account, voicePath, { CallUUID: id, To: account.number, From: from });
  const ticket = answer.body.match(/extraHeaders="([^"]+)"/)?.[1];
  const stream = answer.body.match(/>(wss:[^<]+)/)?.[1];
  if (!ticket || !stream)
    throw new Error(`the call was not taken (HTTP ${answer.status}): ${answer.body.slice(0, 200)}`);
  const path = new URL(stream).pathname;
  const streamId = randomUUID();
  const socket = new WebSocket(`ws://127.0.0.1:${account.publicPort}${path}`, {
    headers: signed(account.token, `${PUBLIC_URL.replace('https:', 'http:')}${path}`, 'socket'),
  });
  call.socket = socket;
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
    socket.once('unexpected-response', (_req, res) =>
      reject(new Error(`the stream was refused (HTTP ${res.statusCode})`)),
    );
  });
  socket.on('error', () => {});
  socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));

  // What the caller hears: when each piece came and how much sound it held.
  let pieces = [];
  let playedTo = performance.now();
  let state = 'greeting';
  let stoppedAt = 0;
  let spoken = 0;
  // Nobody talks before the greeting has been heard; one that never comes is waited for this long.
  let quietSince = performance.now() + GREETING_MS;
  const finish = (lost) => {
    const bytes = pieces.reduce((sum, piece) => sum + piece.bytes, 0);
    const turn = {
      at: stoppedAt,
      lost,
      missingMs: lost ? REPLY_MS : Math.max(0, Math.round((REPLY_BYTES - bytes) / 8)),
    };
    if (pieces.length > 0) turn.delayMs = pieces[0].at - stoppedAt;
    call.turns.push(turn);
    call.answered++;
    call.holes.push(...holesOf(pieces));
    pieces = [];
    state = 'pause';
    quietSince = Math.max(playedTo, performance.now());
  };
  socket.on('message', (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.event === 'checkpoint') {
      // The carrier says so once everything before it has played.
      const played = JSON.stringify({ event: 'playedStream', streamId, name: frame.name });
      setTimeout(
        () => socket.readyState === WebSocket.OPEN && socket.send(played),
        Math.max(0, playedTo - performance.now()),
      );
      if (state === 'waiting' && pieces.length > 0) finish(false);
      return;
    }
    if (frame.event !== 'playAudio') return;
    const at = performance.now();
    call.greetingMs ??= at - placed;
    const bytes = Buffer.byteLength(frame.media.payload, 'base64');
    playedTo = Math.max(playedTo, at) + bytes / 8;
    quietSince = playedTo;
    if (state !== 'waiting') return;
    pieces.push({ at, bytes });
  });

  // The carrier sends a frame every 20 ms, whatever is said. A step that comes late sends what is due.
  const began = performance.now();
  let sent = 0;
  const step = () => {
    const now = performance.now();
    const due = Math.floor((now - began) / FRAME_MS) - sent;
    if (due > 3) call.lateSends += due - 3;
    for (let i = 0; i < due; i++) {
      sent++;
      const talking = state === 'talking';
      socket.send(
        JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: talking ? SPEECH : SILENCE } }),
      );
      if (talking && ++spoken >= SPEECH_FRAMES) {
        state = 'waiting';
        stoppedAt = performance.now();
        pieces = [];
      }
    }
    if ((state === 'greeting' || state === 'pause') && now - quietSince > PAUSE_MS) {
      state = 'talking';
      spoken = 0;
    }
    if (
      state === 'waiting' &&
      now - Math.max(stoppedAt, pieces.at(-1)?.at ?? 0) > (pieces.length > 0 ? 3000 : NO_ANSWER_MS)
    )
      finish(pieces.length === 0);
  };
  const timer = setInterval(step, 10);
  socket.once('close', () => {
    clearInterval(timer);
    call.ended = true;
    void post(account, voicePath.replace(/voice$/, 'action'), { CallUUID: id, To: account.number, From: from }).catch(
      () => {},
    );
  });
}

// ---- The parent -----------------------------------------------------------------------------------

const DO = {
  install({ id, token, number, publicPort }) {
    accounts.set(id, { id, token, number, publicPort, bought: false, attached: false, app: {} });
  },
  voice: ({ id }) => (accounts.get(id)?.attached ? (accounts.get(id).app.answer_url ?? null) : null),
  call: ({ key, id }) => placeCall(key, id),
  /** Whether every call had its first answer, or is over. */
  settled: () => [...calls.values()].every((call) => call.ended || call.answered > 0),
  mark() {
    for (const stream of streams) {
      if (stream.closed) streams.delete(stream);
      Object.assign(stream, { frames: 0, gaps: [], last: undefined });
    }
    for (const call of calls.values()) Object.assign(call, { turns: [], holes: [], lateSends: 0 });
  },
  read: () => ({
    streams: [...streams].map(({ frames, gaps }) => ({ frames, gaps })),
    calls: [...calls.values()].map(({ key, turns, holes, lateSends, greetingMs, problem, ended, asked }) => ({
      key,
      turns,
      holes,
      lateSends,
      greetingMs,
      problem,
      droppedByCardea: ended && !asked,
    })),
    unknown: [...unknown],
  }),
  async hangup() {
    for (const call of calls.values()) {
      call.asked = true;
      call.socket?.close(1000);
    }
    const until = Date.now() + 3000;
    while ([...calls.values()].some((call) => call.socket && !call.ended) && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 50));
    calls.clear();
  },
};

process.on('message', async ({ n, ...message }) => {
  try {
    process.send({ n, value: (await DO[message.do](message)) ?? null });
  } catch (error) {
    process.send({ n, error: error.message });
  }
});
// The parent is gone, also after a kill -9: so is the world.
process.on('disconnect', () => process.exit(0));
server.listen({ host: '127.0.0.1', port: 0 }, () => process.send({ ready: server.address().port }));
