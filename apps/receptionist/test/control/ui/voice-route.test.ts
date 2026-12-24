// PANT-3415 (D110): the Talk page's voice socket. Only a signed-in browser session with write for the
// receptionist starts one, from a page of this listener, with its token in the first message: not the
// operator token, another origin, or a session for another receptionist. Audio goes both ways, End ends
// it, one browser session has one at a time, and the token is in no log line or answer.
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { TalkLeg } from '../../../src/adapters/voice-runtime/livekit/phone.js';
import { VOICE_ROUTE } from '../../../src/control/ui/voice-route.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, ORIGIN, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const HEADERS = { host: SAME_ORIGIN.host, origin: ORIGIN, 'sec-fetch-site': 'same-origin' };

/** A voice leg with no LiveKit: it records what the operator says and answers with one frame each time. */
function fakeLeg() {
  const heard: Int16Array[] = [];
  let end: () => void = () => {};
  let signal: AbortSignal | undefined;
  const legs: TalkLeg[] = [];
  const make = (): TalkLeg => {
    const leg: TalkLeg = {
      session: Promise.resolve('local-voice-0001'),
      ended: new Promise<void>((resolve) => {
        end = resolve;
      }),
      cancel: () => {},
      async join(agent, joined) {
        signal = joined;
        return async (pcm) => {
          heard.push(pcm);
          agent(new Int16Array(320).fill(7));
        };
      },
    };
    legs.push(leg);
    return leg;
  };
  return { make, heard, legs, end: () => end(), aborted: () => signal?.aborted ?? false };
}

/** Opens the socket and collects what the server says. */
async function open(app: FastifyInstance, headers: Record<string, string> = HEADERS) {
  const notices: Record<string, unknown>[] = [];
  const audio: Buffer[] = [];
  let closed: (code: number) => void = () => {};
  const closing = new Promise<number>((resolve) => {
    closed = resolve;
  });
  const ws: WebSocket = await app.injectWS(VOICE_ROUTE, { headers });
  ws.on('message', (data: Buffer, binary: boolean) => {
    if (binary) audio.push(data);
    else notices.push(JSON.parse(data.toString('utf8')));
  });
  ws.on('close', (code) => closed(code));
  const said = async (t: string) => {
    await expect.poll(() => notices.map((n) => n.t)).toContain(t);
  };
  return { ws, notices, audio, closing, said };
}

it('a signed-in person talks by voice; audio goes both ways and End ends it', async () => {
  const home = await initialised();
  const { log, text } = captureLogger();
  const voice = fakeLeg();
  const app = uiServer(home, { log, voice: (slug) => (slug === 'studio' ? voice.make() : undefined) });
  await app.ready();
  const { token } = await signIn(app, home);

  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('session');
  expect(socket.notices[0]).toEqual({ t: 'session', id: 'local-voice-0001' });

  // The operator speaks: 20 ms of 16 kHz PCM; the assistant answers.
  const spoken = new Int16Array(320).fill(1234);
  socket.ws.send(Buffer.from(spoken.buffer));
  await expect.poll(() => voice.heard.length).toBe(1);
  expect(Array.from(voice.heard[0] ?? [])).toEqual(Array.from(spoken));
  await expect.poll(() => socket.audio.length).toBe(1);
  expect(socket.audio[0]?.byteLength).toBe(640);

  // One browser session has one voice conversation at a time.
  const second = await open(app);
  second.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await second.said('busy');
  expect(await second.closing).toBe(1008);

  socket.ws.send(JSON.stringify({ t: 'end' }));
  await socket.said('ended');
  await socket.closing;
  expect(voice.aborted()).toBe(true);

  // The token went in a message, and is in no log line and no answer.
  expect(text()).not.toContain(token);
  expect(JSON.stringify(socket.notices)).not.toContain(token);
});

it('the conversation ending on the assistant side tells the page', async () => {
  const home = await initialised();
  const voice = fakeLeg();
  const app = uiServer(home, { voice: () => voice.make() });
  await app.ready();
  const { token } = await signIn(app, home);
  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('session');
  voice.end();
  await socket.said('ended');
  expect(await socket.closing).toBe(1000);
});

it('nobody else starts one: the operator token, another receptionist, another origin, no start', async () => {
  const home = await initialised();
  const voice = fakeLeg();
  const app = uiServer(home, { voice: () => voice.make() });
  await app.ready();
  const { token } = await signIn(app, home);

  const refusedWith = async (hello: unknown) => {
    const socket = await open(app);
    socket.ws.send(typeof hello === 'string' ? hello : JSON.stringify(hello));
    await socket.said('refused');
    expect(await socket.closing).toBe(1008);
  };
  await refusedWith({ t: 'start', token: operatorTokenOf(home), receptionist: 'studio' });
  await refusedWith({ t: 'start', token: 'not-a-token', receptionist: 'studio' });
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  await refusedWith({ t: 'start', token: other, receptionist: 'studio' });
  await refusedWith({ t: 'start', token, receptionist: '../studio' });
  expect(voice.legs).toHaveLength(0);

  // Audio before the start closes the socket.
  const early = await open(app);
  early.ws.send(Buffer.alloc(640));
  expect(await early.closing).toBe(1008);

  // Another origin, or a plain GET, never gets a socket.
  await expect(open(app, { ...HEADERS, origin: 'https://outside.invalid' })).rejects.toThrow(/403/);
  await expect(open(app, { host: SAME_ORIGIN.host })).rejects.toThrow(/403/);
  const plain = await app.inject({ method: 'GET', url: VOICE_ROUTE, headers: HEADERS });
  expect(plain.statusCode).toBe(404);
});

it('without local voice running the page is told it is unavailable', async () => {
  const home = await initialised();
  const app = uiServer(home, { voice: () => undefined });
  await app.ready();
  const { token } = await signIn(app, home);
  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('unavailable');
  await socket.closing;
});

it('a leg chosen asynchronously (Gemini Live, PANT-3420) talks the same way, and none is unavailable', async () => {
  const home = await initialised();
  const voice = fakeLeg();
  let live = true;
  const app = uiServer(home, { voice: async () => (live ? voice.make() : undefined) });
  await app.ready();
  const { token } = await signIn(app, home);
  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('session');
  socket.ws.send(Buffer.from(new Int16Array(320).fill(99).buffer));
  await expect.poll(() => socket.audio.length).toBe(1);
  socket.ws.send(JSON.stringify({ t: 'end' }));
  await socket.said('ended');
  await socket.closing;

  live = false;
  const none = await open(app);
  none.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await none.said('unavailable');
  await none.closing;
});

it('a conversation ended while the leg is still being chosen cancels it', async () => {
  const home = await initialised();
  const voice = fakeLeg();
  let choose: () => void = () => {};
  const chosen = new Promise<void>((resolve) => {
    choose = resolve;
  });
  let cancelled = 0;
  let asked = 0;
  const app = uiServer(home, {
    voice: async () => {
      asked++;
      await chosen;
      const leg = voice.make();
      return { ...leg, cancel: () => void cancelled++ };
    },
  });
  await app.ready();
  const { token } = await signIn(app, home);
  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await expect.poll(() => asked).toBe(1);
  socket.ws.send(JSON.stringify({ t: 'end' }));
  await socket.said('ended');
  await socket.closing;
  choose();
  await expect.poll(() => cancelled).toBe(1);
  expect(voice.heard).toHaveLength(0);
});
