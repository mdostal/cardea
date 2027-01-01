// S20.80, S20.81, S20.83 (s20-flayr-link): the device-code link against a fake Flayr at the HTTPS boundary, so
// the real address check, body limit and status handling run without contacting a network. D112 (b): the key
// is stored the moment Flayr hands it over, and nothing else (output, log, audit, event, file) holds it.
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLAYR, FLAYR_KEY } from '../../src/adapters/character/flayr.js';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { FLAYR_INSTALL_KEY, flayrLinked, readFlayrKey } from '../../src/character/flayr-account.js';
import { type FlayrLinkClock, linkFlayr, unlinkFlayr } from '../../src/character/flayr-link.js';
import type { HomePath } from '../../src/home/resolve.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { fakeFlayr, install, KEY } from '../adapters/flayr-fake.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { fakeFlayrLink, filesHolding, granted, LINK_KEY, pending, USER_CODE } from './flayr-link-fake.js';

afterEach(() => vi.restoreAllMocks());

/** A clock that moves on by the time asked for, without waiting. */
function fakeClock(start = 1_000_000): FlayrLinkClock & { slept: number[] } {
  let now = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  };
}

const emptyHome = () => mkdtempSync(join(tmpdir(), 'cardea-flayr-link-')) as HomePath;

describe('s20-flayr-link', () => {
  it('S20.80: a fake Flayr approves after two polls; the key is stored and no output, log, audit row or other file holds it', async () => {
    fakeFlayr();
    const { h } = await install();
    const flayr = fakeFlayrLink([pending, pending, granted], { interval: 1 });
    const logged: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });

    const result = await h.run(['character', 'flayr', 'link'], undefined, { isTerminal: true });

    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(result.out).toContain(USER_CODE);
    expect(result.out).toContain(`https://flayr.social/link?code=${USER_CODE}`);
    expect(result.out).toContain('Linked.');
    // The device asks for the read scope as client cardea; each poll is the RFC 8628 grant.
    expect(flayr.seen[0]).toMatchObject({
      method: 'POST',
      host: 'flayr.social',
      path: '/api/v2/link/device',
      body: { client: 'cardea', scope: 'characters:read characters:export' },
    });
    expect(flayr.polls()).toHaveLength(3);
    for (const poll of flayr.polls())
      expect(poll.body).toEqual({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'example-device-code',
        client: 'cardea',
      });

    // In the install's secrets, replacing the pasted key.
    expect(await readFlayrKey(h.home)).toBe(LINK_KEY);
    expect(filesHolding(h.home, LINK_KEY)).toEqual([SECRETS_FILE]);
    const status = await h.run(['character', 'flayr', 'status', '--json']);
    expect(JSON.parse(status.out)).toEqual({ linked: true, base_url: 'https://flayr.social' });
    const everything = [
      result.out,
      result.err,
      status.out,
      ...logged,
      JSON.stringify(await h.systemAudit()),
      JSON.stringify(await h.audit('studio')),
    ].join('\n');
    expect(everything).not.toContain(LINK_KEY);
  });

  it('S20.80: the browser-free core stores the key on arrival and returns only how it ended', async () => {
    const home = emptyHome();
    fakeFlayrLink([pending, pending, granted]);
    const shown: unknown[] = [];
    const clock = fakeClock();
    const end = await linkFlayr(home, (code) => void shown.push(code), { clock });
    expect(end).toBe('linked');
    expect(clock.slept).toEqual([5000, 5000, 5000]);
    expect(JSON.stringify(shown)).not.toContain(LINK_KEY);
    expect(JSON.stringify(shown)).not.toContain('example-device-code');
    expect(await createLocalSecretBackend({ home, env: {} }).read(FLAYR_INSTALL_KEY)).toBe(LINK_KEY);
  });

  it('S20.81: a code that runs out reports "expired" and stores nothing', async () => {
    const home = emptyHome();
    const flayr = fakeFlayrLink([pending], { expires_in: 30 });
    const clock = fakeClock();
    expect(await linkFlayr(home, () => undefined, { clock })).toBe('expired');
    // Polls at 5..25 seconds; at 30 the code is gone and Flayr is not asked again.
    expect(flayr.polls()).toHaveLength(5);
    expect(await flayrLinked(home)).toBe(false);
    expect(readdirSync(home)).not.toContain(SECRETS_FILE);
  });

  it('S20.81: Flayr saying expired_token ends the link as expired, at the terminal too, with nothing stored', async () => {
    fakeFlayr();
    const { h } = await install();
    const before = await readFlayrKey(h.home);
    fakeFlayrLink([pending, { status: 400, json: { error: 'expired_token' } }], { interval: 1 });
    const result = await h.run(['character', 'flayr', 'link'], undefined, { isTerminal: true });
    expect(result.code).toBe(1);
    expect(result.out).toContain('expired');
    expect(result.out).toContain('Nothing was stored');
    expect(await readFlayrKey(h.home)).toBe(before);
  });

  it('honours slow_down by waiting five seconds more, and a turned-down link stores nothing', async () => {
    const home = emptyHome();
    fakeFlayrLink([pending, { status: 400, json: { error: 'slow_down' } }, pending, granted]);
    const clock = fakeClock();
    expect(await linkFlayr(home, () => undefined, { clock })).toBe('linked');
    expect(clock.slept).toEqual([5000, 5000, 10000, 10000]);

    const other = emptyHome();
    fakeFlayrLink([{ status: 400, json: { error: 'access_denied' } }]);
    expect(await linkFlayr(other, () => undefined, { clock: fakeClock() })).toBe('denied');
    expect(await flayrLinked(other)).toBe(false);
  });

  it('PANT-3536: a Flayr with no device link (404) says so plainly, with no "try again"', async () => {
    const home = emptyHome();
    fakeFlayrLink([granted], {}, 204, 404);
    const show = vi.fn();
    const failure = linkFlayr(home, show, { clock: fakeClock() });
    await expect(failure).rejects.toThrow('Flayr cannot start links yet. Paste a read key instead.');
    expect(show).not.toHaveBeenCalled();

    fakeFlayrLink([granted], {}, 204, 500);
    await expect(linkFlayr(home, show, { clock: fakeClock() })).rejects.toThrow(/did not start a link. Try again/);
    expect(await flayrLinked(home)).toBe(false);
  });

  it('refuses a link page that is not on Flayr, before anything is shown', async () => {
    const home = emptyHome();
    fakeFlayrLink([granted], { verification_uri: 'https://elsewhere.example/link' });
    const show = vi.fn();
    await expect(linkFlayr(home, show, { clock: fakeClock() })).rejects.toThrow(/cannot use/);
    expect(show).not.toHaveBeenCalled();
    expect(await flayrLinked(home)).toBe(false);
  });

  it('starts at a terminal only', async () => {
    fakeFlayr();
    const { h } = await install();
    const flayr = fakeFlayrLink([granted]);
    const result = await h.run(['character', 'flayr', 'link']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('not a terminal');
    expect(flayr.seen).toEqual([]);
  });

  it('S20.83: unlink deletes the key and the fake Flayr saw a revoke with it', async () => {
    fakeFlayr();
    const { h } = await install();
    const flayr = fakeFlayrLink([granted], { interval: 1 });
    expect((await h.run(['character', 'flayr', 'link'], undefined, { isTerminal: true })).code).toBe(0);

    const result = await h.run(['character', 'flayr', 'unlink', '--json'], undefined, {
      isTerminal: true,
      confirm: async () => true,
    });

    expect(result.err).toBe('');
    expect(JSON.parse(result.out)).toMatchObject({ unlinked: true, revoked: true });
    const revoke = flayr.seen.find((s) => s.method === 'DELETE');
    expect(revoke).toMatchObject({ host: 'flayr.social', path: '/api/v2/link/key' });
    expect(revoke?.headers.authorization).toBe(`Bearer ${LINK_KEY}`);
    expect(await flayrLinked(h.home)).toBe(false);
    expect(filesHolding(h.home, LINK_KEY)).toEqual([]);
    expect(JSON.stringify(await h.systemAudit())).not.toContain(LINK_KEY);
    // A key can be added again later.
    expect(JSON.parse((await h.run(['character', 'flayr', 'status', '--json'])).out).linked).toBe(false);
  });

  it('S20.83: unlink removes the key even when Flayr does not confirm the revoke', async () => {
    const home = emptyHome();
    await createLocalSecretBackend({ home, env: {} }).write(FLAYR_INSTALL_KEY, LINK_KEY);
    fakeFlayrLink([], {}, 500);
    expect(await unlinkFlayr(home)).toEqual({ linked: true, revoked: false });
    expect(await flayrLinked(home)).toBe(false);
  });

  it("moves a receptionist's older key to the install once, and status never moves it", async () => {
    fakeFlayr();
    const { h } = await install();
    const backend = createLocalSecretBackend({ home: h.home, env: {} });
    // As before S20: the pasted key held by the receptionist.
    await backend.remove(FLAYR_INSTALL_KEY);
    await backend.write(secretKey('studio', FLAYR, FLAYR_KEY), KEY);
    expect(await flayrLinked(h.home)).toBe(true);
    expect(await backend.read(FLAYR_INSTALL_KEY)).toBeUndefined();
    expect(await readFlayrKey(h.home)).toBe(KEY);
    expect(await backend.read(FLAYR_INSTALL_KEY)).toBe(KEY);
    expect(await backend.read(secretKey('studio', FLAYR, FLAYR_KEY))).toBeUndefined();
  });

  it('flayr.base_url points the link at a stand-in Flayr', async () => {
    fakeFlayr();
    const { h } = await install();
    const store = await openSystemStore(h.home);
    try {
      await store.setInstallSetting('flayr.base_url', 'https://flayr.example', { surface: 'cli' });
    } finally {
      await store.close();
    }
    const flayr = fakeFlayrLink([granted], { interval: 1 });
    const result = await h.run(['character', 'flayr', 'link'], undefined, { isTerminal: true });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`https://flayr.example/link?code=${USER_CODE}`);
    expect(new Set(flayr.seen.map((s) => s.host))).toEqual(new Set(['flayr.example']));
  });
});
