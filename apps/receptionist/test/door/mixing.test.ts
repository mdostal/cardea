// The proof the shared page stands on (PANT-4909, D250, D253): two companies with the same receptionist name and marked
// words in everything they hold. On every route, both streams and both sockets the answer comes from the company in the
// path, and no word, request or token of one ever reaches the other.
import { beforeEach, describe, expect, it } from 'vitest';
import { BROWSER_OPERATIONS } from '../../src/control/ui/browser-operations.js';
import { PASSED_ROUTES, REFUSED_OPERATIONS } from '../../src/door/routes.js';
import type { Company } from '../../src/door/store.js';
import { operations } from '../../src/operations/index.js';
import {
  ask,
  CALL,
  company,
  door,
  doorStore,
  join2,
  LIVE,
  readUntil,
  send,
  signIn,
  socket,
  type TestCompany,
  type TestDoor,
} from './support.js';

let one: TestCompany;
let two: TestCompany;
let gate: TestDoor;
let token: string;
let tags: Map<TestCompany, Company>;
const base = (of: TestCompany) => `/ui/c/${tags.get(of)?.tag}`;
const other = (of: TestCompany) => (of === one ? two : one);
/** Each company in turn, back and forth, so that a mix-up of the last one asked would show. */
const inTurn = () => [one, two, one];

beforeEach(async () => {
  one = await company('one', 'Marigold');
  two = await company('two', 'Juniper');
  const store = doorStore();
  tags = new Map([
    [one, await join2(store, one)],
    [two, await join2(store, two)],
  ]);
  gate = await door(store);
  ({ token } = await signIn(gate));
});

/** Runs `call` for `of` and proves that only `of` was asked, with a token of its own. */
async function only<T>(of: TestCompany, call: () => Promise<T>): Promise<T> {
  const before = other(of).seen.length;
  const mine = of.seen.length;
  const answer = await call();
  expect(other(of).seen.length).toBe(before);
  expect(of.seen.length).toBeGreaterThan(mine);
  for (const { headers } of of.seen.slice(mine)) expect(headers.authorization ?? '').not.toContain(token);
  return answer;
}

/** `text` holds the word of `of` and none of the other's. */
function belongs(text: string, of: TestCompany, where: string): void {
  expect(text, where).toContain(of.mark);
  expect(text, where).not.toContain(other(of).mark);
}

const CONCRETE: Readonly<Record<string, string>> = {
  ':session': LIVE.replace(':', '%3A'),
  ':ref': 'studio',
  ':slug': 'studio',
  ':id': CALL,
};

describe('two companies behind one address', () => {
  it('every passed route is answered by the company in its path', async () => {
    const marked = new Set(['/api/v1/status', '/api/live/:session/camera', '/api/live/:session/room']);
    marked.add('/api/v1/calls/:slug/:id/recording');
    for (const route of PASSED_ROUTES) {
      if (route.socket === true || route.stream === true || route.url === '/health') continue;
      const path = route.url.replace(/:[a-z]+/g, (name) => CONCRETE[name] as string);
      for (const of of inTurn()) {
        const answer = await only(of, () =>
          ask(gate.url, `${base(of)}${path}`, { token, ...(route.method === 'POST' ? { body: {} } : {}) }),
        );
        const where = `${route.method} ${path} of ${of.mark}: ${answer.status}`;
        expect(answer.status, where).not.toBe(401);
        expect(answer.status, where).not.toBe(503);
        expect(answer.text, where).not.toContain(other(of).mark);
        if (route.method === 'GET') expect(answer.status, where).toBe(200);
        if (marked.has(route.url)) belongs(answer.text, of, where);
      }
    }
    // Whether a company is there is asked with its key and counts for a second, so each is asked here only once.
    for (const of of [one, two])
      expect((await only(of, () => ask(gate.url, `${base(of)}/health`, { token }))).status).toBe(200);
  });

  it('every operation is answered by the company in its path', async () => {
    const names = operations.operations
      .filter((op) => op.surfaces.api && !Object.hasOwn(REFUSED_OPERATIONS, op.name))
      .map((op) => op.name);
    expect(names.length).toBeGreaterThan(100);
    for (const name of names) {
      for (const of of [one, two]) {
        const answer = await only(of, () =>
          ask(gate.url, `${base(of)}/api/v1/operations/${name}`, { token, body: { slug: 'studio' } }),
        );
        expect(answer.status, `${name}: ${answer.text}`).not.toBe(503);
        expect(answer.text, name).not.toContain(other(of).mark);
      }
    }
    // What the screens show of a company is really there, so the lines above did not only look at refusals.
    for (const [name, body] of [
      ['receptionist.list', {}],
      ['calls.list', { slug: 'studio' }],
      ['calls.show', { slug: 'studio', id: CALL }],
      ['messages.list', { slug: 'studio' }],
    ] as const) {
      expect(BROWSER_OPERATIONS[name], name).toBeDefined();
      for (const of of inTurn()) {
        const answer = await only(of, () => ask(gate.url, `${base(of)}/api/v1/operations/${name}`, { token, body }));
        expect(answer.status, `${name}: ${answer.text}`).toBe(200);
        if (name !== 'calls.list') belongs(answer.text, of, name);
      }
    }
  }, 60_000);

  it('both streams carry the company in their path, side by side', async () => {
    const events = await Promise.all(
      [one, two].map((of) => send(gate.url, `${base(of)}/api/v1/events/stream?slug=studio`, { token })),
    );
    for (const response of events) expect(response.statusCode).toBe(200);
    const reading = events.map((response) => readUntil(response, (text) => text.includes('last line')));
    for (const of of [one, two, one, two]) of.say(`a line of ${of.mark}`);
    for (const of of [one, two]) of.say(`last line of ${of.mark}`);
    const [first, second] = await Promise.all(reading);
    belongs(first as string, one, 'events');
    belongs(second as string, two, 'events');

    const live = `/api/live/${CONCRETE[':session']}/voice`;
    const voices = await Promise.all([one, two].map((of) => send(gate.url, `${base(of)}${live}`, { token })));
    for (const [at, of] of [one, two].entries())
      belongs(await readUntil(voices[at] as never, (text) => text.length > 5), of, 'live voice');
  });

  it('both sockets carry the company in their path, side by side', async () => {
    const start = JSON.stringify({ t: 'start', token, receptionist: 'studio' });
    const talks = await Promise.all([one, two].map((of) => socket(gate.url, `${base(of)}/api/v1/ui/voice`)));
    for (const { ws } of talks) ws.send(start);
    for (const [at, of] of [one, two].entries()) {
      const talk = talks[at] as (typeof talks)[number];
      await expect.poll(() => talk.notices).toEqual([{ t: 'session', id: `talk-${of.mark}` }]);
    }
    for (const [at, of] of [one, two].entries()) {
      const spoken = Buffer.alloc(640, at + 1);
      talks[at]?.ws.send(spoken);
      await expect.poll(() => of.heard.length).toBe(1);
      expect(Buffer.from(of.heard[0]?.buffer as ArrayBuffer)).toEqual(spoken);
      of.play(Buffer.alloc(320, at + 8));
      await expect.poll(() => talks[at]?.sound.length).toBe(1);
      expect(talks[at]?.sound[0]).toEqual(Buffer.alloc(320, at + 8));
    }
    expect(one.heard).toHaveLength(1);
    expect(talks[0]?.sound).toHaveLength(1);

    const writing = await Promise.all([one, two].map((of) => socket(gate.url, `${base(of)}/api/v1/ui/dictation`)));
    for (const [at, of] of [one, two].entries()) {
      const at1 = writing[at] as (typeof writing)[number];
      at1.ws.send(start);
      await expect.poll(() => at1.notices).toEqual([{ t: 'listening' }]);
      at1.ws.send(Buffer.alloc(480));
      await expect.poll(() => at1.notices.at(-1)).toEqual({ t: 'words', text: `words for ${of.mark}` });
    }
  });

  it('two companies that changed places are not taken for each other', async () => {
    const list = (of: TestCompany) =>
      ask(gate.url, `${base(of)}/api/v1/operations/receptionist.list`, { token, body: {} });
    belongs((await list(one)).text, one, 'before');
    belongs((await list(two)).text, two, 'before');
    // The second company now answers where the first one says it is.
    const { writeRunFile } = await import('../../src/home/run-file.js');
    const { urlOf } = await import('./support.js');
    writeRunFile(one.home, { pid: process.pid, operatorUrl: urlOf(two.app) });
    const answer = await list(one);
    expect(answer.status).toBe(503);
    expect(answer.json().error.code).toBe('company_down');
    expect(answer.text).not.toContain(two.mark);
  });
});
