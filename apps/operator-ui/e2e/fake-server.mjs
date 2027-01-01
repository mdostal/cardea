// A stand-in for the operator listener, for the browser smoke: it serves the built app from `dist`
// with the operator UI's Content-Security-Policy and answers a few operations with fixed sample data.
// Each of its two receptionists has one call in progress (`liveCalls`): the event stream replays it and
// the live controls change it as the service does, with the same confirmations and events.
// Bound to 127.0.0.1 on a free port; nothing here reaches the network.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const FAKE_TOKEN = 'tok_smoke_0123456789';
/** The pairing code the fake session route accepts, as `cardea ui pair` would print it. */
export const FAKE_CODE = 'ABCD-EFGH';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** The run of the service the event ids name. */
const RUN = '0a1b2c3d';
const SESSION_ID = 'ui_0123456789abcdef';

/** A sample call per receptionist; `studio` is on a channel that cannot speak a line of the operator's. */
function liveCalls() {
  const call = (slug, sessionId, controls) => {
    const listeners = new Set();
    const events = [];
    const state = { slug, sessionId, controls, mode: 'model', events, listeners };
    state.publish = (type, data, untrusted) => {
      const seq = events.length + 1;
      const body = {
        receptionist: slug,
        data,
        untrusted,
        at: new Date().toISOString(),
        sessionId,
        channel: { id: 'phone', kind: 'live' },
      };
      const frame = `id: ${RUN}:${slug}:${seq}\nevent: ${type}\ndata: ${JSON.stringify(body)}\n\n`;
      events.push(frame);
      for (const listener of listeners) listener(frame);
    };
    const text = (value, source) => ({ text: { text: value, source, truncated: false } });
    state.publish(
      'session.started',
      { mode: 'screen', controls, recording: 'audio', channel: { id: 'phone', kind: 'live' } },
      {
        caller: { text: 'Riley Sample', source: 'party', truncated: false },
      },
    );
    state.publish('reply.spoken', { turn: 0, by: 'model' }, text('Good morning. Who is calling?', 'assistant'));
    state.publish('turn.heard', { turn: 1, modality: 'audio' }, text('It is about <b>a delivery</b>.', 'party'));
    state.spoken = (line) => state.publish('reply.spoken', { turn: 1, by: 'operator' }, text(line, 'operator'));
    return state;
  };
  return [
    call('front-desk', 'c0a80117-0001', [
      'say',
      'take',
      'release',
      'forward_now',
      'end',
      'stop_recording',
      'start_recording',
    ]),
    call('studio', 'c0a80117-0002', ['forward_now', 'end', 'stop_recording']),
  ];
}

/** The confirmation each control asks for, in the operation's own words. */
const CONFIRM = {
  'calls.live.take': (i) =>
    `Take live call ${i.session_id} of ${i.slug}? The receptionist stops answering until you release it.`,
  'calls.live.forward': (i) =>
    `Put live call ${i.session_id} of ${i.slug} through now to ${
      i.target_id ? `the configured target ${i.target_id}` : 'the first configured target'
    }?`,
  'calls.recording.stop': (i) =>
    `Stop recording live call ${i.session_id} of ${i.slug}? Nothing said after this is kept unless you start recording again.`,
  'calls.recording.start': (i) =>
    `Start recording live call ${i.session_id} of ${i.slug}? The caller hears the recording announcement first.`,
  'calls.live.end': (i) => `End live call ${i.session_id} of ${i.slug} now?`,
};

/** Runs one live operation on the sample calls; returns `[status, body]`. */
function liveOperation(calls, name, input) {
  const data = (value) => [200, { data: value, untrusted: {} }];
  const call = calls.find((c) => c.slug === input.slug);
  if (name === 'calls.live.list') {
    const row = call && {
      session_id: call.sessionId,
      takeover_mode: call.mode,
      controls: call.controls,
      forward_target: { id: 'operator', label: 'Front desk' },
    };
    return data({ sessions: row && call.mode !== 'ended' ? [row] : [] });
  }
  if (!call || call.sessionId !== input.session_id || call.mode === 'ended') {
    return [400, { error: { code: 'invalid_input', message: 'not_live: this call is not live.' } }];
  }
  const expected = CONFIRM[name]?.(input);
  if (expected !== undefined && input.confirm !== expected) {
    return [409, { error: { code: 'confirm_required', message: 'Confirmation required', confirm: expected } }];
  }
  const state = (action) => call.publish('takeover.state', { mode: call.mode, action, operatorSessionId: SESSION_ID });
  if (name === 'calls.live.say') {
    state('say');
    call.spoken(input.line);
  } else if (name === 'calls.live.take' || name === 'calls.live.release') {
    call.mode = name === 'calls.live.take' ? 'operator' : 'model';
    state(name === 'calls.live.take' ? 'take' : 'release');
  } else if (name === 'calls.recording.stop') {
    call.publish('recording.state', { from: 'recording', to: 'stopped', reason: 'operator' });
  } else if (name === 'calls.recording.start') {
    call.publish('recording.state', { from: 'stopped', to: 'recording', reason: 'operator' });
  } else if (name === 'calls.live.end') {
    state('end');
    call.mode = 'ended';
    call.publish('session.ended', { outcome: 'ended', why: 'operator_ended' });
  } else {
    return [404, { error: { code: 'not_found', message: 'Unknown operation.' } }];
  }
  return data({ session_id: call.sessionId });
}

/** Sample meetings of `front-desk`: one waits for the operator, one is coming up, one is over. */
function sampleMeetings() {
  const row = (id, inMinutes, state, reason, change = {}) => ({
    id,
    origin: 'invitation',
    starts_at: new Date(Date.now() + inMinutes * 60_000).toISOString(),
    ends_at: new Date(Date.now() + (inMinutes + 30) * 60_000).toISOString(),
    state,
    reason,
    platform: 'google_meet',
    way_in: 'both',
    joiner: null,
    ...change,
  });
  return [
    row('0b6f0c8e-0000-4000-8000-000000000001', 45, 'held', 'unknown_organiser'),
    row('0b6f0c8e-0000-4000-8000-000000000002', 180, 'scheduled', 'trusted_organiser', { platform: 'teams' }),
    row('0b6f0c8e-0000-4000-8000-000000000003', -120, 'ended', 'outcome', { joiner: 'channel.meet-browser' }),
  ];
}

/** Lists the sample meetings and lets one in, with its confirmation; returns `[status, body]`. */
function meetingOperation(meetings, name, input) {
  const rows = input.slug === 'front-desk' ? meetings : [];
  if (name === 'meetings.list') {
    const outside = (text) => ({ text, source: 'party', truncated: false });
    const untrusted =
      rows.length > 0 ? { 'meetings[0].title': outside('<b>Quarterly review</b> of the delivery plan') } : {};
    return [200, { data: { meetings: rows }, untrusted }];
  }
  const meeting = rows.find(({ id }) => id === input.id);
  if (name !== 'meetings.approve' || !meeting) {
    return [404, { error: { code: 'not_found', message: 'Unknown operation.' } }];
  }
  const expected = `Have ${input.slug} join meeting ${input.id} at its start.`;
  if (input.confirm !== expected) {
    return [409, { error: { code: 'confirm_required', message: 'Confirmation required', confirm: expected } }];
  }
  Object.assign(meeting, { state: 'scheduled', reason: 'operator' });
  return [200, { data: { id: meeting.id, state: 'scheduled', changed: true }, untrusted: {} }];
}

/** Four receptionists of one business and one of another (PANT-3519): short name, business, usual name. */
const RECEPTIONISTS = [
  ['front-desk', 'Example Studio', 'Ada, front desk'],
  ['studio', 'Example Studio', 'Ada, screener'],
  ['studio-sales', 'Example Studio', 'Grace, sales'],
  ['studio-team', 'Example Studio', 'Grace, team assistant'],
  ['garden', 'Example Garden', 'Front desk'],
];
const operatorText = (text) => ({ text, source: 'operator', truncated: false });

/** @param {string[][]} receptionists short name, business, usual name */
const operationsOf = (receptionists, /** The operator's own names, by short name. */ ownNames = new Map()) => ({
  'channels.list': () => ({ data: { channels: [] }, untrusted: {} }),
  'receptionist.list': () => ({
    data: { receptionists: receptionists.map(([slug]) => ({ slug, named: ownNames.has(slug), state: 'ready' })) },
    untrusted: Object.fromEntries(
      receptionists.flatMap(([slug, brand, usual], index) => [
        [`receptionists[${index}].brand`, operatorText(brand)],
        [`receptionists[${index}].name`, operatorText(ownNames.get(slug) ?? usual)],
      ]),
    ),
  }),
  'receptionist.rename': ({ slug, name }) => {
    if (name) ownNames.set(slug, name);
    else ownNames.delete(slug);
    return { data: { slug, named: ownNames.has(slug) }, untrusted: {} };
  },
});

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-security-policy': CSP, ...headers });
  response.end(body);
}

const json = (response, status, body) =>
  send(response, status, JSON.stringify(body), { 'content-type': 'application/json' });

/** @param {{ dist?: string, receptionists?: string[][] }} [options] */
export async function startFakeServer(options = {}) {
  const dist = options.dist ?? fileURLToPath(new URL('../dist', import.meta.url));
  /** @type {{ method: string; url: string; authorization: string | undefined }[]} */
  const requests = [];
  /** What the live controls sent, in order. @type {{ name: string; input: Record<string, unknown> }[]} */
  const live = [];
  const calls = liveCalls();
  const operations = operationsOf(options.receptionists ?? RECEPTIONISTS);
  const meetings = sampleMeetings();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push({ method: request.method ?? 'GET', url: url.pathname, authorization: request.headers.authorization });

    if (url.pathname === '/api/v1/ui/session' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      let code = '';
      try {
        const sent = JSON.parse(body);
        if (sent.this_computer === true) return json(response, 200, { code_needed: true });
        code = sent.code;
      } catch {}
      if (code !== FAKE_CODE)
        return json(response, 401, { error: { code: 'unauthorized', message: 'That code did not work.' } });
      return json(response, 200, {
        token: FAKE_TOKEN,
        id: SESSION_ID,
        expires_at: new Date(Date.now() + 12 * 3600_000).toISOString(),
        scopes: ['read', 'read_sensitive', 'write'],
        receptionists: ['front-desk', 'studio'],
      });
    }

    if (url.pathname.startsWith('/api/')) {
      if (request.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
        return json(response, 401, { error: { code: 'unauthorized', message: 'Sign in again.' } });
      }
      if (url.pathname === '/api/v1/events/stream') {
        // One stream for every receptionist, as the page opens it (PANT-3886).
        if (url.searchParams.get('receptionists') !== 'all')
          return json(response, 400, { error: { code: 'invalid_input', message: 'Pass receptionists=all.' } });
        const last = String(request.headers['last-event-id'] ?? '').replace(`${RUN}:`, '');
        const after = new Map(last.split(',').map((one) => [one.split(':')[0], Number(one.split(':')[1])]));
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        const listener = (frame) => response.write(frame);
        for (const call of calls) {
          response.write(call.events.slice(after.get(call.slug) ?? 0).join('') || ': open\n\n');
          call.listeners.add(listener);
        }
        const now = calls.map((call) => [
          call.slug,
          { seq: call.events.length, sessions: call.mode === 'ended' ? [] : [call.sessionId] },
        ]);
        response.write(
          `event: live\ndata: ${JSON.stringify({ run: RUN, receptionists: Object.fromEntries(now) })}\n\n`,
        );
        request.on('close', () => {
          for (const call of calls) call.listeners.delete(listener);
        });
        return;
      }
      const name = url.pathname.slice('/api/v1/operations/'.length);
      if (request.method === 'POST' && (name.startsWith('calls.live.') || name.startsWith('calls.recording.'))) {
        let body = '';
        for await (const chunk of request) body += chunk;
        const input = JSON.parse(body);
        if (name !== 'calls.live.list') live.push({ name, input });
        return json(response, ...liveOperation(calls, name, input));
      }
      if (request.method === 'POST' && name.startsWith('meetings.')) {
        let body = '';
        for await (const chunk of request) body += chunk;
        return json(response, ...meetingOperation(meetings, name, JSON.parse(body)));
      }
      const operation = request.method === 'POST' ? operations[name] : undefined;
      if (!operation) return json(response, 404, { error: { code: 'not_found', message: 'Unknown operation.' } });
      let body = '';
      for await (const chunk of request) body += chunk;
      return json(response, 200, operation(JSON.parse(body || '{}')));
    }

    // Static files from dist; any other path is a screen address and gets index.html.
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = extname(path) ? join(dist, path) : join(dist, 'index.html');
    if (!file.startsWith(dist)) return send(response, 403, 'forbidden');
    try {
      const body = await readFile(file);
      send(response, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    } catch {
      send(response, 404, 'not found', { 'content-type': 'text/plain' });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake server: no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    live,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve(undefined));
        // An open event stream would keep it waiting.
        server.closeAllConnections();
      }),
  };
}
