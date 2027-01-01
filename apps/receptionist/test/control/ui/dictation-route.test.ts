// PANT-3517: speaking into a text box. Only a signed-in browser session with write for the receptionist starts one,
// from a page of this listener, with its token in the first message. The sound goes to the speech-to-text and only
// its words come back; Stop ends it, nothing runs without a speech-to-text, and the token is in no log line.
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { StreamingStt } from '../../../src/contracts/meeting.js';
import { DICTATION_ROUTE } from '../../../src/control/ui/dictation-route.js';
import { revokeUiSession } from '../../../src/home/token.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, ORIGIN, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const HEADERS = { host: SAME_ORIGIN.host, origin: ORIGIN, 'sec-fetch-site': 'same-origin' };

/** A speech-to-text with no provider: every frame it is given is heard as one more word. */
function fakeEars() {
  const heard: Int16Array[] = [];
  let closed = 0;
  let fail: () => void = () => {};
  const stt: StreamingStt = (final, failed) => {
    fail = failed;
    return {
      push(samples) {
        heard.push(samples);
        final(`word ${heard.length}`);
      },
      close() {
        closed++;
      },
    };
  };
  return { stt, heard, closed: () => closed, fail: () => fail() };
}

async function open(app: FastifyInstance, headers: Record<string, string> = HEADERS) {
  const notices: Record<string, unknown>[] = [];
  let closed: (code: number) => void = () => {};
  const closing = new Promise<number>((resolve) => {
    closed = resolve;
  });
  const ws: WebSocket = await app.injectWS(DICTATION_ROUTE, { headers });
  ws.on('message', (data: Buffer, binary: boolean) => {
    if (!binary) notices.push(JSON.parse(data.toString('utf8')));
  });
  ws.on('close', (code) => closed(code));
  const said = async (t: string) => {
    await expect.poll(() => notices.map((n) => n.t), { timeout: 4000 }).toContain(t);
  };
  return { ws, notices, closing, said };
}

it('a signed-in person speaks; the words come back and Stop ends it', async () => {
  const home = await initialised();
  const { log, text } = captureLogger();
  const ears = fakeEars();
  const app = uiServer(home, { log, dictation: async (slug) => (slug === 'studio' ? ears.stt : undefined) });
  await app.ready();
  const { token } = await signIn(app, home);

  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('listening');
  const spoken = new Int16Array(480).fill(1234);
  socket.ws.send(Buffer.from(spoken.buffer));
  await expect.poll(() => socket.notices).toContainEqual({ t: 'words', text: 'word 1' });
  expect(Array.from(ears.heard[0] ?? [])).toEqual(Array.from(spoken));

  // One browser session dictates in one place at a time.
  const second = await open(app);
  second.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await second.said('busy');
  expect(await second.closing).toBe(1008);

  socket.ws.send(JSON.stringify({ t: 'stop' }));
  await socket.said('ended');
  expect(await socket.closing).toBe(1000);
  expect(ears.closed()).toBe(1);
  expect(text()).not.toContain(token);
  expect(JSON.stringify(socket.notices)).not.toContain(token);
});

it('a speech-to-text that fails, or none at all, says it is unavailable', async () => {
  const home = await initialised();
  const ears = fakeEars();
  let have = true;
  const app = uiServer(home, { dictation: async () => (have ? ears.stt : undefined) });
  await app.ready();
  const { token } = await signIn(app, home);
  const failing = await open(app);
  failing.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await failing.said('listening');
  ears.fail();
  await failing.said('unavailable');
  await failing.closing;

  have = false;
  const none = await open(app);
  none.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await none.said('unavailable');
  await none.closing;
});

it('nobody else starts one, and nothing is heard before the start', async () => {
  const home = await initialised();
  const ears = fakeEars();
  let asked = 0;
  const app = uiServer(home, {
    dictation: async () => {
      asked++;
      return ears.stt;
    },
  });
  await app.ready();
  const { token } = await signIn(app, home);
  const refusedWith = async (hello: unknown) => {
    const socket = await open(app);
    socket.ws.send(JSON.stringify(hello));
    await socket.said('refused');
    expect(await socket.closing).toBe(1008);
  };
  await refusedWith({ t: 'start', token: operatorTokenOf(home), receptionist: 'studio' });
  await refusedWith({ t: 'start', token: 'not-a-token', receptionist: 'studio' });
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  await refusedWith({ t: 'start', token: other, receptionist: 'studio' });
  await refusedWith({ t: 'start', token, receptionist: '../studio' });
  expect(asked).toBe(0);

  const early = await open(app);
  early.ws.send(Buffer.alloc(960));
  expect(await early.closing).toBe(1008);
  expect(ears.heard).toHaveLength(0);

  await expect(open(app, { ...HEADERS, origin: 'https://outside.invalid' })).rejects.toThrow(/403/);
  const plain = await app.inject({ method: 'GET', url: DICTATION_ROUTE, headers: HEADERS });
  expect(plain.statusCode).toBe(404);
});

it('closes an open dictation socket promptly when its browser session is revoked', async () => {
  const home = await initialised();
  const ears = fakeEars();
  const app = uiServer(home, { dictation: async () => ears.stt });
  await app.ready();
  const { id, token } = await signIn(app, home);
  const socket = await open(app);
  socket.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await socket.said('listening');

  expect(revokeUiSession(home, id)).toBe(true);
  await socket.said('refused');
  expect(await socket.closing).toBe(1008);
  expect(ears.closed()).toBe(1);
});
