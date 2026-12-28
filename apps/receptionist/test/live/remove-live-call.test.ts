// PANT-2407: removing a receptionist that is on a call. Everything goes through the service
// `cardea start` runs and the command a person types: the call arrives from a fake carrier at the
// public listener, and `cardea receptionist remove` runs as the CLI does, with its own services. It
// finds the service through the run file and asks it, over the operator API, to refuse new calls,
// let the call finish and end it, before it deletes anything.
import { existsSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUN_FILE, runningService, writeRunFile } from '../../src/home/run-file.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { fakeInstall, SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll, until } from '../support/live-phone.js';

/** The default `closingLines.limit` of the screening settings, which this install does not change. */
const CLOSING_LINE = 'I am sorry, I have to end the call now. Goodbye.';

/**
 * The default drain time (`drainSeconds`, 60 s in lifecycle/remove.ts). A removal that finishes well under it
 * did not wait out the drain. Limits sit far below it but far above a slow, loaded machine: gates run at low
 * priority beside other work, and a CLI start alone can take several seconds there (PANT-2915).
 */
const DEFAULT_DRAIN_MS = 60_000;
const WELL_UNDER_DRAIN_MS = DEFAULT_DRAIN_MS / 2;

let phone: LivePhone | undefined;
let alone: ReturnType<typeof fakeInstall> | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
  await alone?.close();
  alone = undefined;
});

const reply = (say: string) => ({ say, action: null });
const dirOf = (p: LivePhone, slug = SLUG) => join(p.h.home, 'receptionists', slug);

async function talking() {
  phone = await livePhone();
  const call = await phone.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await until(async () => (await phone?.live())?.length === 1);
  const id = (await phone.live())[0]?.session_id ?? '';
  return { phone, call, relay, id };
}

/** Watches, every millisecond, that the receptionist's files are never gone while the caller is still connected. */
function watchOrder(p: LivePhone, relay: { isOpen(): boolean }) {
  let deletedUnderCall = false;
  const timer = setInterval(() => {
    if (relay.isOpen() && !existsSync(join(dirOf(p), 'cardea.db'))) deletedUnderCall = true;
  }, 1);
  return {
    stop(): boolean {
      clearInterval(timer);
      return deletedUnderCall;
    },
  };
}

interface Removed {
  slug: string;
  counts: { calls: number };
  callsNotKept: string[];
}

/** `cardea receptionist remove`, confirmed by the person at the terminal. */
async function remove(p: LivePhone, slug: string, ...flags: string[]): Promise<{ removed?: Removed; err: string }> {
  const run = await p.h.run(['receptionist', 'remove', slug, ...flags, '--json'], { confirm: true });
  return run.err === '' ? { removed: JSON.parse(run.out) as Removed, err: '' } : { err: run.err };
}

const stateOf = async (p: LivePhone, slug: string): Promise<string | undefined> => {
  const listed = await p.api('receptionist.list', {});
  return (listed.body.data.receptionists as { slug: string; state: string }[]).find((r) => r.slug === slug)?.state;
};

/** Nothing at warn level or above was logged, and no unhandled error was printed. */
function expectQuietLog(p: LivePhone): void {
  const lines = p.h.printed().split('\n');
  // The one warning of a start is that the public listener is on, which this install asked for. The
  // scripted model has no answer for the summary of a call that ends, and the service says so.
  const expected = ['"public listener enabled"', 'the script has no more model decisions'];
  const loud = lines.filter(
    (line) => /"level":(40|50|60)/.test(line) && !expected.some((known) => line.includes(known)),
  );
  expect(loud).toEqual([]);
  expect(p.h.printed()).not.toMatch(/unhandled/i);
}

describe('removing a receptionist that is on a call in the running service', () => {
  it('refuses new calls at once, lets the call go on for the drain time, then ends it with the closing line before deleting', async () => {
    const { phone: p, relay } = await talking();
    p.h.script([reply('Thank you, Riley.'), reply('Yes, I am still here.')]);
    await sayAll(relay, ['Hello, this is Riley Sample.']);

    const began = performance.now();
    const order = watchOrder(p, relay);
    const removal = remove(p, SLUG, '--drain-seconds', '2');
    await until(async () => (await stateOf(p, SLUG)) === 'removing');
    // The removal's first request to the service refuses new calls; it is sent as soon as the state is set.
    await until(
      async () => (await p.api('calls.live.list', { slug: SLUG })).status !== 200 || performance.now() - began > 300,
    );
    expect((await p.carrier.call()).busy).toBe(true);

    // The call in progress goes on, and its files are still there.
    await sayAll(relay, ['Are you still there?']);
    expect(relay.texts().at(-1)?.token).toBe('Yes, I am still here.');
    expect(relay.isOpen()).toBe(true);
    expect(existsSync(dirOf(p))).toBe(true);

    // At the end of the drain time the caller hears the closing line and the call is ended.
    await waitFor(() => !relay.isOpen());
    expect(performance.now() - began).toBeGreaterThanOrEqual(1900);
    expect(relay.texts().at(-1)?.token).toBe(CLOSING_LINE);
    expect(relay.handoff()).toMatchObject({ kind: 'end' });

    const { removed, err } = await removal;
    expect(err).toBe('');
    expect(order.stop(), 'files deleted while the caller was connected').toBe(false);
    // The record of the call was in the file when it was counted for the tombstone and deleted.
    // The new call answered busy is kept as a missed call (PANT-3654), so two were counted.
    expect(removed).toMatchObject({ slug: SLUG, counts: { calls: 2 }, callsNotKept: [] });
    expect(existsSync(dirOf(p))).toBe(false);
    expect(await stateOf(p, SLUG)).toBeUndefined();
    expectQuietLog(p);
  });

  it('finishes as soon as the caller hangs up, without waiting out the drain time', async () => {
    const { phone: p, call, relay } = await talking();
    const order = watchOrder(p, relay);
    const began = performance.now();
    const removal = remove(p, SLUG, '--drain-seconds', '120');
    await until(async () => (await stateOf(p, SLUG)) === 'removing');
    await call.hangUp();
    const { removed, err } = await removal;
    expect(err).toBe('');
    expect(performance.now() - began).toBeLessThan(20_000);
    expect(order.stop()).toBe(false);
    expect(removed).toMatchObject({ counts: { calls: 1 }, callsNotKept: [] });
    expect(existsSync(dirOf(p))).toBe(false);
    expectQuietLog(p);
  });

  it('with --now ends the call at once with the closing line, before anything is deleted', async () => {
    const { phone: p, relay } = await talking();
    const began = performance.now();
    const order = watchOrder(p, relay);
    const removal = remove(p, SLUG, '--now');
    await waitFor(() => !relay.isOpen());
    expect(performance.now() - began).toBeLessThan(WELL_UNDER_DRAIN_MS / 2);
    expect(relay.texts().at(-1)?.token).toBe(CLOSING_LINE);
    expect(relay.handoff()).toMatchObject({ kind: 'end' });

    const { removed, err } = await removal;
    expect(err).toBe('');
    expect(order.stop(), 'files deleted while the caller was connected').toBe(false);
    expect(removed).toMatchObject({ counts: { calls: 1 }, callsNotKept: [] });
    expect(existsSync(dirOf(p))).toBe(false);
    expectQuietLog(p);
  });

  it('leaves a live call of another receptionist of the install alone (D10)', async () => {
    const { phone: p, call, relay, id } = await talking();
    p.h.script([reply('Thank you, Riley.'), reply('Yes, go on.')]);
    await sayAll(relay, ['Hello, this is Riley Sample.']);

    // The other receptionist is removed: the call goes on, and so do new calls.
    const { removed, err } = await remove(p, OTHER_SLUG, '--now');
    expect(err).toBe('');
    expect(removed).toMatchObject({ slug: OTHER_SLUG, callsNotKept: [] });
    expect(existsSync(dirOf(p, OTHER_SLUG))).toBe(false);
    expect(relay.isOpen()).toBe(true);
    expect((await p.live()).map((row) => row.session_id)).toEqual([id]);
    await sayAll(relay, ['May I go on?']);
    expect(relay.texts().at(-1)?.token).toBe('Yes, go on.');
    const next = await p.carrier.call();
    expect(next.busy).toBe(false);
    // Connected and hung up: a call that was answered and never connected keeps the service's stop waiting.
    const nextRelay = await next.connect();
    await waitFor(() => nextRelay.isOpen());
    await next.hangUp();
    expect(existsSync(join(dirOf(p), 'cardea.db'))).toBe(true);
    expectQuietLog(p);
    await call.hangUp();
  });

  it('ends its own test conversation too, and writes it before the deletion', async () => {
    const { phone: p, relay } = await talking();
    const own = await p.api('talk.start', { slug: SLUG });
    expect(own.status).toBe(200);

    const removal = remove(p, SLUG, '--now');
    await waitFor(() => !relay.isOpen());
    const { removed, err } = await removal;
    expect(err).toBe('');
    // The phone call and the typed conversation were both in the file when it was counted.
    expect(removed).toMatchObject({ counts: { calls: 2 }, callsNotKept: [] });
    const gone = await p.api('talk.say', { session_id: String(own.body.data.session_id), text: 'Hello?' });
    expect(gone.status).toBeGreaterThanOrEqual(400);
    expectQuietLog(p);
  });

  it('release does nothing for a receptionist that is not being removed, or for a token that may not', async () => {
    const { phone: p, call, relay, id } = await talking();
    for (const step of ['refuse', 'finish']) {
      const refused = await p.api('receptionist.release', { slug: SLUG, step });
      expect(refused.status, step).toBe(400);
      expect(refused.body.error.message, step).toContain('is not being removed');
    }
    expect((await p.api('receptionist.release', { slug: SLUG, step: 'finish' }, 'not-the-token')).status).toBe(401);
    expect(relay.isOpen()).toBe(true);
    expect((await p.live()).map((row) => row.session_id)).toEqual([id]);
    const next = await p.carrier.call();
    expect(next.busy).toBe(false);
    // Connected and hung up: a call that was answered and never connected keeps the service's stop waiting.
    const nextRelay = await next.connect();
    await waitFor(() => nextRelay.isOpen());
    await next.hangUp();
    await call.hangUp();
  });

  it('the service says where it runs while it runs, without a credential, and no longer after it stops', async () => {
    phone = await livePhone();
    expect(runningService(phone.h.home)).toEqual({
      pid: process.pid,
      operatorUrl: phone.operatorUrl,
      publicUrl: phone.publicUrl,
    });
    expect(JSON.stringify(runningService(phone.h.home))).not.toContain(phone.bearer);
    await phone.h.started[0]?.close();
    expect(runningService(phone.h.home)).toBeUndefined();
    expect(existsSync(join(phone.h.home, RUN_FILE))).toBe(false);
  });
});

/** A loopback address that was just listened on and closed: nothing answers there. */
async function closedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

describe('removing a receptionist with no service running', () => {
  async function installed() {
    alone = fakeInstall();
    const made = await alone.run(['init', '--answers', alone.answersFile()]);
    expect(made.err).toBe('');
    return alone;
  }

  it('removes it as before', async () => {
    const h = await installed();
    expect(runningService(h.home)).toBeUndefined();
    const began = performance.now();
    const run = await h.run(['receptionist', 'remove', SLUG, '--json'], { confirm: true });
    expect(run.err).toBe('');
    expect(JSON.parse(run.out)).toMatchObject({ slug: SLUG, counts: { calls: 0 }, callsNotKept: [] });
    expect(performance.now() - began).toBeLessThan(WELL_UNDER_DRAIN_MS);
    expect(existsSync(join(h.home, 'receptionists', SLUG))).toBe(false);
  });

  it('ignores the file of a service that died or whose address no longer answers', async () => {
    const h = await installed();
    // A process id that no process has, then this one's with an address nothing listens on.
    const nowhere = await closedAddress();
    writeRunFile(h.home, { pid: 2 ** 22 + 7, operatorUrl: nowhere });
    expect(runningService(h.home)).toBeUndefined();
    writeRunFile(h.home, { pid: process.pid, operatorUrl: nowhere });
    const run = await h.run(['receptionist', 'remove', SLUG, '--json'], { confirm: true });
    expect(run.err).toBe('');
    expect(JSON.parse(run.out)).toMatchObject({ slug: SLUG, callsNotKept: [] });
    expect(existsSync(join(h.home, 'receptionists', SLUG))).toBe(false);
  });
});
