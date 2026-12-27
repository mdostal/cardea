// A fake Plivo network for the fake run of `scripts/live-acceptance` (PANT-2788): the REST API the
// install and the script use (numbers, applications, outbound calls) and a small call engine that runs
// Plivo XML on call legs. Audio is text-audio (`text-audio.ts`): a leg that speaks is heard by its peer.
//
// The legs of a scripted call, as on the real network:
//   L1  the script's outbound call from the caller number; runs the script's caller webhooks
//   L2  the inbound leg on the install's number; runs the install's application (greeting, Stream, Dial)
//   D1  the leg the install's <Dial> places; it plays confirmSound and waits for confirmKey
//   D2  the inbound leg on the operator number; runs the script's operator webhooks
// L1 and L2 are a pair, D1 and D2 are a pair; a confirmed Dial bridges L2 to D1. Every callback is
// signed with the account's auth token over its public address (Plivo V3), then delivered on loopback.
// What the real network sends is recorded by `scripts/live-acceptance --spend` (test/fixtures/plivo-live)
// and `contract.test.ts` checks `callbackParams` against it. Fake numbers in the 555 range only.
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { parseTwiml, type TwimlNode } from '../support/fake-carrier.js';
import type { LoopbackServer } from '../support/pack-servers.js';
import { encodeSpeech, SpeechDecoder } from './text-audio.js';

/** The Plivo V3 signature of a callback to `url` (no query) carrying `params`; a socket has none. */
export function plivoSignature(url: string, params: Record<string, string> | undefined, token: string, nonce: string) {
  const sorted = params
    ? `?${Object.keys(params)
        .sort()
        .map((key) => key + params[key])
        .join('')}`
    : '';
  return createHmac('sha256', token).update(`${url}${sorted}.${nonce}`).digest('base64');
}

/** The kinds of callback the engine sends, named as the recorded fixtures name them. */
export type CallbackKind = 'answer' | 'redirect' | 'getinput' | 'confirm' | 'dial-event' | 'dial-action' | 'hangup';

export interface LegInfo {
  id: string;
  requestUuid: string;
  aLeg: string;
  from: string;
  to: string;
  direction: 'inbound' | 'outbound';
}

/** The form fields of one callback. Pure, so the contract test can hold it against live recordings. */
export function callbackParams(
  kind: CallbackKind,
  leg: LegInfo,
  extra: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    CallUUID: leg.id,
    RequestUUID: leg.requestUuid,
    ALegUUID: leg.aLeg,
    ALegRequestUUID: leg.requestUuid,
    From: leg.from,
    To: leg.to,
    Direction: leg.direction,
    CallStatus: kind === 'hangup' ? 'completed' : 'in-progress',
  };
  if (kind === 'answer') base.Event = 'StartApp';
  if (kind === 'redirect') base.Event = 'Redirect';
  if (kind === 'hangup') Object.assign(base, { Event: 'Hangup', HangupCause: 'NORMAL_CLEARING' });
  return { ...base, ...extra };
}

interface App {
  app_id: string;
  app_name: string;
  answer_url: string;
  answer_method: string;
  hangup_url?: string;
  hangup_method?: string;
}

interface Leg extends LegInfo {
  label: string;
  peer?: Leg;
  bridged?: Leg;
  alive: boolean;
  buffer: string[];
  lastHeard: number;
  stream?: (text: string) => void;
  closeStream?: () => void;
  onDigit?: (digit: string) => void;
  hangupUrl?: string;
}

export interface FakePlivoOptions {
  authId: string;
  authToken: string;
  /** Numbers the account owns, digits only. */
  owned: string[];
  /** Numbers a search offers, digits only. */
  forSale: string[];
  /** Where a public https or wss address is served on loopback (the proxy). */
  deliver(url: URL): URL;
}

export interface FakePlivo extends LoopbackServer {
  /** What each leg heard or said, in order, for a failing run's report. */
  transcript: { leg: string; event: string; text: string }[];
  /** Legs still up. */
  live(): number;
  /** The application each owned number runs, if any. */
  appOf(number: string): App | undefined;
  /** Errors the engine met (a callback that failed, XML it could not follow). */
  errors: string[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function fakePlivoNet(opts: FakePlivoOptions): Promise<FakePlivo> {
  const owned = new Map<string, string | null>(opts.owned.map((n) => [n, null]));
  const forSale = new Set(opts.forSale);
  const apps = new Map<string, App>();
  const legs = new Set<Leg>();
  const sockets = new Set<WebSocket>();
  const transcript: FakePlivo['transcript'] = [];
  const errors: string[] = [];
  let nextApp = 1000;
  let closed = false;

  // ---- legs, audio and digits ----------------------------------------------------------------------
  function newLeg(label: string, info: Omit<LegInfo, 'id' | 'aLeg'> & { aLeg?: string }): Leg {
    const id = randomUUID();
    const leg: Leg = { ...info, id, aLeg: info.aLeg ?? id, label, alive: true, buffer: [], lastHeard: 0 };
    legs.add(leg);
    return leg;
  }
  /** Audio reaching `leg` from its pair: through a bridge, into a stream, or held for <GetInput>. */
  function hear(leg: Leg | undefined, text: string): void {
    if (!leg?.alive || !text) return;
    if (leg.bridged) {
      send(leg.bridged, text);
      return;
    }
    transcript.push({ leg: leg.label, event: 'heard', text });
    if (leg.stream) {
      leg.stream(text);
      return;
    }
    leg.buffer.push(text);
    leg.lastHeard = Date.now();
  }
  function send(leg: Leg, text: string): void {
    if (!leg.alive) return;
    transcript.push({ leg: leg.label, event: 'said', text });
    hear(leg.peer, text);
  }
  function digit(leg: Leg, key: string): void {
    const target = leg.peer?.bridged ?? leg.peer;
    transcript.push({ leg: leg.label, event: 'dtmf', text: key });
    target?.onDigit?.(key);
  }
  function hangup(leg: Leg): void {
    if (!leg.alive) return;
    leg.alive = false;
    transcript.push({ leg: leg.label, event: 'hangup', text: '' });
    leg.closeStream?.();
    legs.delete(leg);
    if (leg.hangupUrl) void callback(leg.hangupUrl, callbackParams('hangup', leg)).catch(() => {});
    if (leg.peer) hangup(leg.peer);
  }

  // ---- callbacks -------------------------------------------------------------------------------------
  async function callback(url: string, params: Record<string, string>): Promise<string> {
    const nonce = String(Math.floor(Math.random() * 1e12));
    const target = opts.deliver(new URL(url));
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-plivo-signature-v3': plivoSignature(url.split('?')[0] as string, params, opts.authToken, nonce),
        'x-plivo-signature-v3-nonce': nonce,
      },
      body: new URLSearchParams(params).toString(),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
    return body;
  }

  // ---- the XML engine --------------------------------------------------------------------------------
  async function run(leg: Leg, xml: string): Promise<void> {
    try {
      let verbs = parseTwiml(xml).children;
      for (let i = 0; i < verbs.length && leg.alive && !closed; i++) {
        const next = await verb(leg, verbs[i] as TwimlNode);
        if (next !== undefined) {
          verbs = parseTwiml(next).children;
          i = -1;
        }
      }
    } catch (error) {
      errors.push(`${leg.label}: ${(error as Error).message}`);
    }
    hangup(leg); // A call whose document runs out is hung up.
  }

  async function listen(leg: Leg, timeoutMs: number, quietMs = 600): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (leg.alive && !closed && Date.now() < deadline) {
      if (leg.buffer.length > 0 && Date.now() - leg.lastHeard >= quietMs) break;
      await sleep(25);
    }
    return leg.buffer.splice(0).join(' ');
  }

  async function verb(leg: Leg, node: TwimlNode): Promise<string | undefined> {
    const text = node.text.trim();
    switch (node.name) {
      case 'Speak':
        send(leg, text);
        return;
      case 'Wait':
        await sleep(Number(node.attrs.length ?? 1) * 1000);
        return;
      case 'Hangup':
        hangup(leg);
        return;
      case 'Redirect':
        return callback(text, callbackParams('redirect', leg));
      case 'DTMF':
        for (const key of text) digit(leg, key);
        return;
      case 'GetInput': {
        if (node.attrs.inputType !== 'speech') throw new Error('the fake GetInput listens for speech only');
        const speech = await listen(leg, Number(node.attrs.executionTimeout ?? 15) * 1000);
        // With nothing heard the action is not called and the next element runs.
        if (!speech || !leg.alive || !node.attrs.action) return;
        const params = callbackParams('getinput', leg, { InputType: 'speech', Speech: speech });
        const next = await callback(node.attrs.action, params);
        return node.attrs.redirect === 'false' ? undefined : next;
      }
      case 'Stream':
        return stream(leg, node, text);
      case 'Dial':
        return dial(leg, node);
      default:
        throw new Error(`the fake network does not run <${node.name}>`);
    }
  }

  async function stream(leg: Leg, node: TwimlNode, address: string): Promise<undefined> {
    const nonce = String(Math.floor(Math.random() * 1e12));
    const ws = new WebSocket(opts.deliver(new URL(address)).href, {
      headers: {
        'x-plivo-signature-v3': plivoSignature(address, undefined, opts.authToken, nonce),
        'x-plivo-signature-v3-nonce': nonce,
      },
    });
    sockets.add(ws);
    const streamId = randomUUID();
    const decoder = new SpeechDecoder();
    let sequence = 0;
    await new Promise<void>((done) => {
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            event: 'start',
            sequenceNumber: sequence++,
            start: {
              callId: leg.id,
              streamId,
              accountId: opts.authId,
              tracks: ['inbound'],
              mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 },
            },
            extra_headers: node.attrs.extraHeaders ?? '',
          }),
        );
        leg.stream = (line) => {
          const bytes = encodeSpeech(line);
          for (let i = 0; i < bytes.length; i += 160) {
            const media = { track: 'inbound', timestamp: String(Date.now()), chunk: sequence, payload: '' };
            media.payload = bytes.subarray(i, i + 160).toString('base64');
            ws.send(JSON.stringify({ event: 'media', sequenceNumber: sequence++, streamId, media }));
          }
        };
        for (const line of leg.buffer.splice(0)) leg.stream(line);
      });
      leg.closeStream = () => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: 'stop', streamId }));
        ws.close();
      };
      ws.on('message', (data) => {
        const frame = JSON.parse(String(data)) as {
          event: string;
          media?: { payload: string };
          name?: string;
        };
        if (frame.event === 'playAudio' && frame.media) {
          for (const line of decoder.push(Buffer.from(frame.media.payload, 'base64'))) send(leg, line);
        } else if (frame.event === 'checkpoint') {
          ws.send(JSON.stringify({ event: 'playedStream', streamId, name: frame.name }));
        }
      });
      ws.on('error', (error) => errors.push(`${leg.label} stream: ${error.message}`));
      ws.on('close', () => done());
    });
    sockets.delete(ws);
    delete leg.stream;
    delete leg.closeStream;
    return undefined;
  }

  async function dial(a: Leg, node: TwimlNode): Promise<string | undefined> {
    const number = (node.children.find((c) => c.name === 'Number')?.text ?? '').trim().replace(/^\+/, '');
    const timeoutMs = Number(node.attrs.timeout ?? 30) * 1000;
    const callerId = (node.attrs.callerId ?? a.from).replace(/^\+/, '');
    const app = appOf(number);
    let status = 'failed';
    let b: Leg | undefined;
    if (app) {
      // The dialled leg, and the inbound leg it becomes on the operator number. Caller ID is the A leg's caller.
      b = newLeg('D1', { requestUuid: randomUUID(), aLeg: a.id, from: callerId, to: number, direction: 'outbound' });
      const answered = newLeg('D2', { requestUuid: randomUUID(), from: callerId, to: number, direction: 'inbound' });
      b.peer = answered;
      answered.peer = b;
      if (app.hangup_url) answered.hangupUrl = app.hangup_url;
      let confirmed = !node.attrs.confirmKey;
      b.onDigit = (key) => {
        if (key === node.attrs.confirmKey) confirmed = true;
      };
      void callback(app.answer_url, callbackParams('answer', answered))
        .then((xml) => run(answered, xml))
        .catch((error: Error) => {
          errors.push(`D2 answer: ${error.message}`);
          hangup(answered);
        });
      // What Plivo's documentation names, in the order Cardea takes for granted; a live probe has to confirm it.
      const tell = async (event: string) => {
        if (!node.attrs.callbackUrl || !b) return;
        const params = callbackParams('dial-event', a, {
          DialAction: event,
          DialALegUUID: a.id,
          DialBLegUUID: b.id,
          DialBLegStatus: event,
        });
        await callback(node.attrs.callbackUrl, params).catch((error: Error) => {
          errors.push(`dial event: ${error.message}`);
        });
      };
      await tell('answer');
      if (node.attrs.confirmSound) {
        const sound = await callback(node.attrs.confirmSound, callbackParams('confirm', b)).catch((error: Error) => {
          errors.push(`confirmSound: ${error.message}`);
          return '<Response/>';
        });
        for (const child of parseTwiml(sound).children) if (child.name === 'Speak') send(b, child.text.trim());
      }
      const deadline = Date.now() + timeoutMs;
      while (!confirmed && a.alive && b.alive && Date.now() < deadline && !closed) await sleep(25);
      if (confirmed && a.alive && b.alive) {
        status = 'completed';
        a.bridged = b;
        b.bridged = a;
        transcript.push({ leg: 'L2', event: 'bridged', text: number });
        void tell('connected');
        while (a.alive && b.alive && !closed) await sleep(25);
        delete a.bridged;
        delete b.bridged;
      } else status = b.alive ? 'no-answer' : 'busy';
      hangup(b);
      await tell('hangup');
    }
    if (!node.attrs.action) return;
    const params = callbackParams('dial-action', a, {
      DialStatus: status,
      DialALegUUID: a.id,
      DialAction: 'hangup',
      ...(b ? { DialBLegUUID: b.id, DialBLegStatus: status === 'completed' ? 'hangup' : status } : {}),
    });
    const next = await callback(node.attrs.action, params);
    return a.alive ? next : undefined;
  }

  function appOf(number: string): App | undefined {
    const id = owned.get(number);
    return id ? apps.get(id) : undefined;
  }

  /** The script's outbound call: L1 runs `answer_url`, L2 rings the called number's application. */
  function fire(from: string, to: string, answerUrl: string, hangupUrl?: string): string {
    const requestUuid = randomUUID();
    const target = appOf(to);
    if (!owned.has(from)) throw new Error(`the fake account does not own ${from}`);
    if (!target) throw new Error(`${to} runs no application on the fake network`);
    const l1 = newLeg('L1', { requestUuid, from, to, direction: 'outbound' });
    const l2 = newLeg('L2', { requestUuid: randomUUID(), from, to, direction: 'inbound' });
    l1.peer = l2;
    l2.peer = l1;
    if (hangupUrl) l1.hangupUrl = hangupUrl;
    if (target.hangup_url) l2.hangupUrl = target.hangup_url;
    for (const [leg, url] of [
      [l2, target.answer_url],
      [l1, answerUrl],
    ] as const) {
      void callback(url, callbackParams('answer', leg))
        .then((xml) => run(leg, xml))
        .catch((error: Error) => {
          errors.push(`${leg.label} answer: ${error.message}`);
          hangup(leg);
        });
    }
    return requestUuid;
  }

  // ---- the REST API ----------------------------------------------------------------------------------
  const expected = `Basic ${Buffer.from(`${opts.authId}:${opts.authToken}`).toString('base64')}`;
  const server = createServer((req, res) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://plivo');
      const prefix = `/v1/Account/${opts.authId}/`;
      if (req.headers.authorization !== expected) return json(401, { error: 'authentication failed' });
      if (!url.pathname.startsWith(prefix)) return json(404, { error: 'not found' });
      const path = url.pathname.slice(prefix.length);
      const raw = await readBody(req);
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, string>;
      const post = req.method === 'POST';
      const appPath = (id: string) => `${prefix}Application/${id}/`;
      if (path === '' && !post) return json(200, { account_type: 'standard', auth_id: opts.authId });
      if (path === 'PhoneNumber/' && !post) {
        const objects = [...forSale].map((number) => ({ number, voice_enabled: true, monthly_rental_rate: '0.50' }));
        return json(200, { objects, meta: { next: null } });
      }
      let match = /^PhoneNumber\/(\d+)\/$/.exec(path);
      if (match && post) {
        const number = match[1] as string;
        if (!forSale.delete(number)) return json(404, { error: 'not for sale' });
        owned.set(number, null);
        return json(201, { status: 'fulfilled', numbers: [{ number, status: 'Success' }] });
      }
      if (path === 'Number/' && !post) {
        const objects = [...owned].map(([number, app]) => ({
          number,
          voice_enabled: true,
          application: app ? appPath(app) : null,
        }));
        return json(200, { objects, meta: { next: null } });
      }
      match = /^Number\/(\d+)\/$/.exec(path);
      if (match) {
        const number = match[1] as string;
        if (!owned.has(number)) return json(404, { error: 'not found' });
        if (req.method === 'DELETE') {
          owned.delete(number);
          return json(204, {});
        }
        if (post) {
          if (body.app_id !== undefined && !apps.has(body.app_id)) return json(404, { error: 'no such application' });
          owned.set(number, body.app_id ?? null);
          return json(202, { message: 'changed' });
        }
        const app = owned.get(number);
        return json(200, { number, voice_enabled: true, application: app ? appPath(app) : null });
      }
      if (path === 'Application/' && post) {
        const app_id = String(nextApp++);
        apps.set(app_id, { answer_method: 'POST', ...body, app_id } as App);
        return json(201, { message: 'created', app_id });
      }
      match = /^Application\/(\d+)\/$/.exec(path);
      if (match) {
        const app = apps.get(match[1] as string);
        if (!app) return json(404, { error: 'not found' });
        if (req.method === 'DELETE') {
          apps.delete(app.app_id);
          for (const [number, id] of owned) if (id === app.app_id) owned.set(number, null);
          return json(204, {});
        }
        if (post) {
          Object.assign(app, body);
          return json(202, { message: 'changed' });
        }
        return json(200, app);
      }
      if (path === 'Call/' && post) {
        const { from, to, answer_url, hangup_url } = body;
        if (!from || !to || !answer_url) return json(400, { error: 'from, to and answer_url are required' });
        const request_uuid = fire(from.replace(/^\+/, ''), to.replace(/^\+/, ''), answer_url, hangup_url);
        return json(201, { message: 'call fired', request_uuid });
      }
      return json(404, { error: 'not found' });
    })().catch((error: unknown) => json(400, { error: String(error) }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    transcript,
    errors,
    live: () => legs.size,
    appOf,
    close: () =>
      new Promise((resolve) => {
        closed = true;
        for (const leg of [...legs]) hangup(leg);
        for (const ws of sockets) ws.terminate();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
