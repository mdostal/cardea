// Two whole companies behind one shared page (PANT-4909): each a home made by `cardea init` with the same receptionist
// name, a real operator listener with every route it can have, and marked words in everything it holds. The words are
// invented. The door listens on a real port too, so what a test reads came through two real connections.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { WebSocket } from 'ws';
import type { TalkLeg } from '../../src/adapters/voice-runtime/livekit/phone.js';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { cliServices } from '../../src/cli/services.js';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createEventStream } from '../../src/control/events-stream/index.js';
import { registerGuards } from '../../src/control/guards.js';
import { createMcpHttpPlugin } from '../../src/control/mcp/http.js';
import { joinDoor } from '../../src/control/ui/door-route.js';
import { createOperatorUi } from '../../src/control/ui/mount.js';
import { createPairing } from '../../src/control/ui/pairing.js';
import { recordUiAudit } from '../../src/core/main.js';
import { createDoorServer, type DoorOptions } from '../../src/door/server.js';
import { type Company, type DoorStore, openDoorStore } from '../../src/door/store.js';
import { createEventBus, createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/index.js';
import type { HomePath } from '../../src/home/resolve.js';
import { writeRunFile } from '../../src/home/run-file.js';
import { createTokenReader, secretsPath } from '../../src/home/token.js';
import { characterModelMount } from '../../src/http/character-model.js';
import { liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { recordingPlaybackMount } from '../../src/http/recording-playback.js';
import { operations } from '../../src/operations/index.js';
import { addressCheckMount } from '../../src/operator-address/check.js';
import { certificateGate } from '../../src/public-address/tls-gate.js';
import { saveAdapterKeys } from '../../src/settings/adapter-keys.js';
import { saveInstallModel } from '../../src/settings/install-model.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { callWithMessage, facts, message } from '../calls-store/fixtures.js';
import { cardea } from '../cli/helpers.js';
import { captureLogger, track } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { installCharacterWithModel } from '../support/character-with-model.js';
import { faceModelBytes } from '../support/face-model.js';
import { testHomeRoot } from '../support/test-home.js';

export const LIVE = 'talk:0001';
export const CALL = 'call-0001';

/** A request as a company saw it. */
export interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

export interface TestCompany {
  /** The word that is in everything this company holds. */
  mark: string;
  home: HomePath;
  app: FastifyInstance;
  seen: Seen[];
  /** Says a line in the live conversation. */
  say(text: string): void;
  /** Sound for the page, as the talk of this company makes it; false when it was dropped or nobody listens. */
  play(bytes: Buffer): void;
  heard: Int16Array[];
  /** Bytes for whoever listens to the live conversation; the route ends a listener that is far behind. */
  relay(bytes: Buffer): void;
  /** Listens again after `app` was closed. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

async function prepared(name: string, mark: string): Promise<HomePath> {
  const home = join(testHomeRoot(), name) as HomePath;
  const env = { CARDEA_HOME: home };
  const init = await cardea(
    env,
    ...['init', '--yes', '--receptionist', 'studio', '--no-record-audio'],
    ...['--brand', `Example ${mark}`, '--blurb', `Design by ${mark}.`],
  );
  expect(init.exitCode, init.err).toBe(0);
  const known = await cardea(
    env,
    ...['knowledge', 'add', 'studio', '--kind', 'info', '--title', `About ${mark}`, '--body', `${mark} opens at nine.`],
  );
  expect(known.exitCode, known.err).toBe(0);
  installCharacterWithModel(home, 'studio', faceModelBytes({ vrm: 1 }), 'vrm');
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  const said = message(1, { reason: `Asks for ${mark}.`, summary: `Wants ${mark} to call back.` });
  await recordCall(
    await stores.get('studio' as Slug),
    callWithMessage(1, {
      message: said,
      summary: said.summary,
      facts: facts({ turns: [{ idx: 0, role: 'party', text: `Is this ${mark}?` }] }),
    }),
  );
  await stores.closeAll();
  await registry.close();
  return home;
}

/** One company, listening. `mark` must be one word. */
export async function company(name: string, mark: string): Promise<TestCompany> {
  const home = await prepared(name, mark);
  const seen: Seen[] = [];
  const heard: Int16Array[] = [];
  const bus = createEventBus({ clock: { now: () => Date.now() } });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: { now: () => Date.now() } });
  onCleanup(() => journal.close());
  const ref = { scopeId: 'studio', sessionId: LIVE, channel: { id: 'console', kind: 'message' as const } };
  bus.publish({
    ...ref,
    type: 'session.started',
    data: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed', mode: 'screen', controls: [] },
  });
  let turn = 0;
  let speak: ((pcm: Int16Array) => void) | undefined;
  const leg = (): TalkLeg => ({
    session: Promise.resolve(`talk-${mark}`),
    ended: new Promise(() => undefined),
    cancel: () => undefined,
    async join(agent) {
      speak = agent;
      return async (pcm) => void heard.push(pcm);
    },
  });
  const listening: StreamingStt = (final) => ({
    push: () => final(`words for ${mark}`),
    close: () => undefined,
  });
  const picture = (what: string) => ({ scopeId: 'studio', frame: { jpeg: Buffer.from(`${what} ${mark}`), at: 0 } });
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const media = {
    camera: (id: string) => (id === LIVE ? picture('camera') : undefined),
    room: (id: string) => (id === LIVE ? picture('room') : undefined),
    voice: (id: string) =>
      id === LIVE
        ? {
            scopeId: 'studio',
            listen: ({ chunk }: { chunk(bytes: Uint8Array): void }) => {
              chunk(Buffer.from(`voice ${mark}`));
              listeners.add(chunk);
              return () => void listeners.delete(chunk);
            },
          }
        : undefined,
  };

  const build = () => {
    const streams = createEventStream({ bus, journal });
    const services = cliServices({ CARDEA_HOME: home });
    const app = createOperatorServer({
      version: '9.9.9-test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: createTokenReader(secretsPath(home)),
        listReceptionists: async () => [{ slug: 'studio', brand: `Example ${mark}`, state: 'ready' }],
      },
      control: Object.assign(
        async (scope: FastifyInstance) => {
          scope.addHook('onRequest', async (request) => {
            seen.push({ method: request.method, url: request.url, headers: request.headers });
          });
          registerGuards(scope, { bindHost: '127.0.0.1', env: {} });
          await scope.register(createApiPlugin(operations, { home, services }));
          await scope.register(
            createMcpHttpPlugin(operations, { home, services }, { policy: { bindHost: '127.0.0.1' } }),
          );
        },
        { [Symbol.for('skip-override')]: true },
      ),
      events: { streams },
      ui: createOperatorUi({
        person: { ops: operations, services, saveModel: saveInstallModel, saveKeys: saveAdapterKeys },
        openSignIn: async () => {
          throw new Error('No test browser');
        },
        home,
        env: {},
        bindHost: '127.0.0.1',
        audit: (kind) => recordUiAudit(home, kind),
        bus,
        voice: () => leg(),
        dictation: async () => listening,
      }),
      addressCheck: addressCheckMount(home),
      certificateGate: certificateGate(home, async () => ({})),
      liveMedia: liveMediaMount({ media: media as never }),
      recordings: recordingPlaybackMount({
        home,
        play: async () => ({
          kind: 'audio',
          audio: { status: 200, contentType: 'audio/wav', body: new Blob([`recording ${mark}`]).stream() as never },
        }),
      }),
      characterModels: characterModelMount({ home, answering: async () => undefined }),
    });
    // A company asks itself its state now and then; a connection it keeps for that would hold up its end for 72 s.
    let ending: NodeJS.Timeout;
    app.addHook('preClose', async () => {
      ending = setInterval(() => app.server.closeAllConnections(), 50);
    });
    app.addHook('onClose', async () => {
      clearInterval(ending);
      streams.dispose();
    });
    return track(app);
  };

  const one: TestCompany = {
    mark,
    home,
    app: build(),
    seen,
    heard,
    say: (text) =>
      void bus.publish({
        ...ref,
        type: 'turn.heard',
        data: { turn: ++turn, modality: 'text' },
        untrusted: { text: { text, source: 'party', truncated: false } },
      }),
    play: (bytes) => speak?.(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)),
    relay: (bytes) => {
      for (const chunk of [...listeners]) chunk(bytes);
    },
    async start() {
      one.app = build();
      await listen();
    },
    async stop() {
      await one.app.close();
      writeFileSync(join(home, 'service.json'), '{}');
    },
  };
  const listen = async () => {
    await one.app.listen({ host: '127.0.0.1', port: 0 });
    writeRunFile(home, { pid: process.pid, operatorUrl: urlOf(one.app) });
  };
  await listen();
  return one;
}

export const urlOf = (app: FastifyInstance): string => `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

/** A page folder of the test's own: the real one is not built here. */
export function pageFolder(): string {
  const dist = join(testHomeRoot(), 'page');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(
    join(dist, 'index.html'),
    '<!doctype html><html><head><title>Cardea</title></head><body></body></html>',
  );
  writeFileSync(join(dist, 'assets', 'app.js'), 'export {};');
  writeFileSync(join(dist, 'manifest.webmanifest'), '{}');
  writeFileSync(join(dist, 'sw.js'), '// worker');
  return dist;
}

export function doorStore(clock?: () => number): DoorStore {
  return openDoorStore(join(testHomeRoot(), 'door') as HomePath, clock);
}

/** Joins `one` to the door as `cardea door add` does. */
export async function join2(store: DoorStore, one: TestCompany): Promise<Company> {
  const key = randomBytes(32).toString('base64url');
  await joinDoor(one.home, key);
  return store.addCompany({ name: `Example ${one.mark}`, folder: one.home, key }) as Company;
}

export interface TestDoor {
  app: FastifyInstance;
  store: DoorStore;
  url: string;
  log(): string;
}

export async function door(store: DoorStore, opts: Partial<DoorOptions> = {}): Promise<TestDoor> {
  const { log, text } = captureLogger();
  const app = track(createDoorServer({ store, logger: log, dist: pageFolder(), watchMs: 50, ...opts }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, store, url: urlOf(app), log: text };
}

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
  json(): any;
}

export interface Ask {
  method?: string;
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** The body as it is, in place of `body`. */
  raw?: Buffer;
}

/** The request as a page of this address sends it; nothing of `path` is changed on the way. */
export function send(url: string, path: string, ask: Ask = {}): Promise<IncomingMessage> {
  const method = ask.method ?? (ask.body === undefined && ask.raw === undefined ? 'GET' : 'POST');
  const payload = ask.raw ?? (ask.body === undefined ? undefined : Buffer.from(JSON.stringify(ask.body)));
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const call = httpRequest({
      hostname,
      port,
      path,
      method,
      agent: false,
      headers: {
        ...(method === 'GET' ? {} : { origin: url }),
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': payload.length }),
        ...(ask.token === undefined ? {} : { authorization: `Bearer ${ask.token}` }),
        ...ask.headers,
      },
    });
    call.once('error', reject);
    call.once('response', resolve);
    call.end(payload);
  });
}

export async function ask(url: string, path: string, how: Ask = {}): Promise<Answer> {
  const response = await send(url, path, how);
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const text = body.toString('utf8');
  return { status: response.statusCode ?? 0, headers: response.headers, body, text, json: () => JSON.parse(text) };
}

/** Reads an answer that does not end by itself until `enough`, then breaks it off. */
export async function readUntil(response: IncomingMessage, enough: (text: string) => boolean): Promise<string> {
  let text = '';
  for await (const chunk of response) {
    text += String(chunk);
    if (enough(text)) break;
  }
  response.destroy();
  return text;
}

/** Signs a device in with a new code. */
export async function signIn(
  { url, store }: Pick<TestDoor, 'url' | 'store'>,
  device = 'Test phone',
  remember = true,
  now = new Date(),
): Promise<{ token: string; id: string; expires_at: string }> {
  const code = createPairing(store.folder, { receptionists: [], name: null }, now);
  const answer = await ask(url, '/door/v1/session', { body: { code, device, remember } });
  expect(answer.status, answer.text).toBe(200);
  return answer.json();
}

export interface Socket {
  ws: WebSocket;
  notices: any[];
  sound: Buffer[];
  closed: Promise<number>;
}

export function socket(url: string, path: string, headers: Record<string, string> = { origin: url }): Promise<Socket> {
  const ws = new WebSocket(`${url.replace('http', 'ws')}${path}`, { headers });
  const notices: unknown[] = [];
  const sound: Buffer[] = [];
  ws.on('message', (data: Buffer, binary: boolean) => {
    if (binary) sound.push(data);
    else notices.push(JSON.parse(String(data)));
  });
  onCleanup(() => ws.terminate());
  const closed = new Promise<number>((resolve) => ws.once('close', resolve));
  return new Promise((resolve, reject) => {
    ws.once('error', reject);
    ws.once('open', () => resolve({ ws, notices, sound, closed }));
  });
}
