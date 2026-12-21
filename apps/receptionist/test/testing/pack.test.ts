// PANT-2778: the test provider pack's checks. The pack only ever points at this machine, and the switch
// is refused before anything is read unless CARDEA_HOME is a marked test home. The end-to-end proof
// through the built binary is test/e2e/test-pack-start.test.ts; these cover the refusals and the rewrite.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fixedTunnel,
  loadTestPack,
  packFetch,
  packSeams,
  readTestPack,
  rewriteSocketUrl,
  rewriteUrl,
  TEST_HOME_MARKER,
  TEST_PACK_ENV,
  testHomeProblem,
  testPackSchema,
} from '../../src/testing/pack.js';
import { setSocketRewrite, socketUrl } from '../../src/testing/socket-url.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-pack-unit-'));
  dirs.push(dir);
  return dir;
}

function testHome(root: string, marked: boolean): string {
  const home = join(root, 'home');
  mkdirSync(home);
  if (marked) writeFileSync(join(home, TEST_HOME_MARKER), '');
  return home;
}

describe('the pack file', () => {
  it('accepts loopback fakes and an https public address', () => {
    const pack = {
      v: 1,
      carrier: 'http://127.0.0.1:4100',
      publicUrl: 'https://cardea.example.com',
      hosts: { 'api.cal.com': 'http://localhost:4200', 'api.openai.com': 'http://[::1]:4300/base' },
    };
    expect(testPackSchema.safeParse(pack).success).toBe(true);
  });

  it.each([
    ['a carrier off this machine', { v: 1, carrier: 'http://carrier.example.com' }],
    ['an https carrier', { v: 1, carrier: 'https://127.0.0.1:4100' }],
    ['a carrier with credentials', { v: 1, carrier: 'http://user:pass@127.0.0.1:4100' }],
    ['a host mapped off this machine', { v: 1, hosts: { 'api.cal.com': 'http://fake-calendar.example.com' } }],
    ['an upper-case host name', { v: 1, hosts: { 'API.cal.com': 'http://127.0.0.1:1' } }],
    ['a plain-http public address', { v: 1, publicUrl: 'http://cardea.example.com' }],
    ['a public address with a path', { v: 1, publicUrl: 'https://cardea.example.com/x' }],
    ['a public address with a trailing slash', { v: 1, publicUrl: 'https://cardea.example.com/' }],
    ['an unknown key', { v: 1, carrierUrl: 'http://127.0.0.1:1' }],
    ['another version', { v: 2 }],
  ])('refuses %s', (_name, pack) => {
    expect(testPackSchema.safeParse(pack).success).toBe(false);
  });

  it('names the first problem when the file is read', () => {
    const file = join(scratch(), 'pack.json');
    writeFileSync(file, JSON.stringify({ v: 1, carrier: 'http://carrier.example.com' }));
    expect(() => readTestPack(file)).toThrow(`${TEST_PACK_ENV}: carrier must be an http address on this machine`);
    writeFileSync(file, '{ not json');
    expect(() => readTestPack(file)).toThrow('cannot read the pack file');
  });
});

describe('the test home', () => {
  it('is only a directory holding the marker file', () => {
    const root = scratch();
    expect(testHomeProblem(undefined)).toContain('needs CARDEA_HOME');
    expect(testHomeProblem('')).toContain('needs CARDEA_HOME');
    expect(testHomeProblem(join(root, 'missing'))).toContain('does not exist');
    expect(testHomeProblem(testHome(root, false))).toContain('is not a test home');
    const disguised = testHome(scratch(), false);
    mkdirSync(join(disguised, TEST_HOME_MARKER));
    expect(testHomeProblem(disguised)).toContain('is not a test home');
    const marked = testHome(scratch(), true);
    expect(testHomeProblem(marked)).toBeUndefined();
  });
});

describe('loadTestPack', () => {
  it('does nothing without the switch', () => {
    const before = globalThis.fetch;
    expect(loadTestPack({}, ['start'])).toEqual({ ok: true, on: false, seams: {} });
    expect(loadTestPack({ [TEST_PACK_ENV]: '' }, ['start'])).toEqual({ ok: true, on: false, seams: {} });
    expect(globalThis.fetch).toBe(before);
  });

  it('refuses --home, an unmarked home and a bad pack before touching fetch', () => {
    const before = globalThis.fetch;
    const root = scratch();
    const pack = join(root, 'pack.json');
    writeFileSync(pack, JSON.stringify({ v: 1 }));
    const marked = testHome(root, true);

    for (const argv of [
      ['--home', marked, 'start'],
      [`--home=${marked}`, 'start'],
    ]) {
      const load = loadTestPack({ [TEST_PACK_ENV]: pack, CARDEA_HOME: marked }, argv);
      expect(load).toEqual({ ok: false, message: expect.stringContaining('refused with --home') });
    }
    const unmarked = testHome(scratch(), false);
    expect(loadTestPack({ [TEST_PACK_ENV]: pack, CARDEA_HOME: unmarked }, ['start'])).toEqual({
      ok: false,
      message: expect.stringContaining('is not a test home'),
    });
    expect(loadTestPack({ [TEST_PACK_ENV]: pack }, ['start'])).toEqual({
      ok: false,
      message: expect.stringContaining('needs CARDEA_HOME'),
    });
    const bad = join(root, 'bad.json');
    writeFileSync(bad, JSON.stringify({ v: 1, publicUrl: 'http://cardea.example.com' }));
    expect(loadTestPack({ [TEST_PACK_ENV]: bad, CARDEA_HOME: marked }, ['start'])).toEqual({
      ok: false,
      message: expect.stringContaining('publicUrl'),
    });
    expect(globalThis.fetch).toBe(before);
  });
});

describe('the fetch rewrite', () => {
  const hosts = { 'api.cal.com': 'http://127.0.0.1:4200', 'api.openai.com': 'http://127.0.0.1:4300/base/' };

  it('sends a mapped host to its loopback base, keeping the path and query', () => {
    expect(rewriteUrl(new URL('https://api.cal.com/v2/bookings?take=2'), hosts)?.href).toBe(
      'http://127.0.0.1:4200/v2/bookings?take=2',
    );
    expect(rewriteUrl(new URL('https://API.openai.com/v1/chat'), hosts)?.href).toBe(
      'http://127.0.0.1:4300/base/v1/chat',
    );
  });

  it('lets loopback and data addresses through and refuses every other host', () => {
    expect(rewriteUrl(new URL('http://127.0.0.1:9/x'), hosts)?.href).toBe('http://127.0.0.1:9/x');
    expect(rewriteUrl(new URL('data:text/plain,hi'), hosts)?.protocol).toBe('data:');
    expect(rewriteUrl(new URL('https://api.twilio.com/2010-04-01'), hosts)).toBeUndefined();
    expect(rewriteUrl(new URL('ftp://api.cal.example/x'), hosts)).toBeUndefined();
  });

  it('rewrites strings and Requests, and rejects a refused host without calling out', async () => {
    const seen: string[] = [];
    const inner = (async (input: string | URL | Request) => {
      seen.push(input instanceof Request ? input.url : String(input));
      return new Response('ok');
    }) as typeof fetch;
    const wrapped = packFetch(inner, hosts);
    await wrapped('https://api.cal.com/v2/bookings');
    await wrapped(new Request('https://api.cal.com/v2/me', { method: 'POST', body: '{}' }));
    await expect(wrapped('https://example.org/')).rejects.toThrow('refused a request to example.org');
    expect(seen).toEqual(['http://127.0.0.1:4200/v2/bookings', 'http://127.0.0.1:4200/v2/me']);
  });
});

describe('the socket rewrite (PANT-2788)', () => {
  const hosts = { 'api.deepgram.com': 'http://127.0.0.1:4400' };

  it('sends a mapped host to its loopback base over ws, keeping the path and query', () => {
    expect(rewriteSocketUrl(new URL('wss://api.deepgram.com/v1/listen?model=nova-3'), hosts)?.href).toBe(
      'ws://127.0.0.1:4400/v1/listen?model=nova-3',
    );
  });

  it('leaves loopback sockets alone and refuses every other host', () => {
    expect(rewriteSocketUrl(new URL('ws://127.0.0.1:9/x'), hosts)?.href).toBe('ws://127.0.0.1:9/x');
    expect(rewriteSocketUrl(new URL('wss://example.org/x'), hosts)).toBeUndefined();
    expect(rewriteSocketUrl(new URL('https://api.deepgram.com/v1/speak'), hosts)).toBeUndefined();
  });

  it('is used by socketUrl once installed, and refuses unmapped hosts', () => {
    expect(socketUrl('wss://api.deepgram.com/v1/listen')).toBe('wss://api.deepgram.com/v1/listen');
    setSocketRewrite((url) => rewriteSocketUrl(url, hosts));
    try {
      expect(socketUrl('wss://api.deepgram.com/v1/listen')).toBe('ws://127.0.0.1:4400/v1/listen');
      expect(() => socketUrl('wss://example.org/v1')).toThrow('refused a socket to example.org');
    } finally {
      setSocketRewrite((url) => url);
    }
  });
});

describe('the seams', () => {
  it('swap the carrier and the tunnel only when the pack names them', async () => {
    expect(packSeams({ v: 1 })).toEqual({});
    const seams = packSeams({ v: 1, carrier: 'http://127.0.0.1:4100', publicUrl: 'https://cardea.example.com' });
    expect(seams.adapters?.some((d) => d.id === 'numbers.twilio')).toBe(true);
    expect(seams.hooks).toHaveLength(1);
    const handle = await fixedTunnel('https://cardea.example.com').start({ host: '127.0.0.1', port: 1 } as never);
    expect(handle.publicUrl).toBe('https://cardea.example.com');
  });
});
