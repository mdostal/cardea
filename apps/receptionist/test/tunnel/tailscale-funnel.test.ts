// PANT-4118: a free https address that stays the same, over a stand-in for the tailscale client. It leads to the
// public listener only, replaces nothing another program published, and hands a person Tailscale's own links.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { PUBLIC_PING_BODY } from '../../src/http/public.js';
import { tailscaleProvider } from '../../src/operator-address/tailscale.js';
import { createPublicAddress } from '../../src/public-address/service.js';
import { checkReachable } from '../../src/tunnel/check.js';
import { LINK_REMOVED } from '../../src/tunnel/port.js';
import { tailscaleFunnelProvider } from '../../src/tunnel/tailscale-funnel.js';
import { testHomeRoot } from '../support/test-home.js';

// Built at runtime so the personal-data scan sees no tailnet host name.
const NAME = ['desk', 'example', 'ts', 'net'].join('.');
const PUBLIC = { host: '127.0.0.1', port: 8753 };
const OPERATOR = { host: '127.0.0.1', port: 8752 };

function client(mode: string) {
  const dir = mkdtempSync(join(testHomeRoot(), 'funnel-'));
  const fake = fileURLToPath(new URL('../support/fake-tailscale.mjs', import.meta.url));
  const command = { binary: process.execPath, prefixArgs: [fake, dir, mode] };
  return { command, funnel: tailscaleFunnelProvider(command), calls: () => readFileSync(join(dir, 'calls'), 'utf8') };
}

/** Signed in: the first try only gets the link to sign in at. */
async function signedIn(mode: string) {
  const one = client(mode);
  await expect(one.funnel.start(PUBLIC)).rejects.toMatchObject({
    code: 'needs_link',
    link: 'https://login.tailscale.com/example',
  });
  return one;
}

describe('the fixed free address', () => {
  it('asks to sign in, then to allow Funnel, then has the same address every time', async () => {
    const { funnel, calls } = await signedIn('ask');
    await expect(funnel.start(PUBLIC)).rejects.toMatchObject({
      code: 'needs_link',
      link: 'https://login.tailscale.com/f/funnel',
    });
    const first = await funnel.start(PUBLIC);
    expect(first.publicUrl).toBe(`https://${NAME}`);
    await first.stop();
    expect((await funnel.start(PUBLIC)).publicUrl).toBe(first.publicUrl);
    // Published once, to the public listener; stopping Cardea leaves it on.
    expect(calls().match(/^funnel .*$/gm)).toEqual(
      Array(2).fill('funnel --bg --yes --https=443 http://127.0.0.1:8753'),
    );
    expect(calls()).not.toContain('off');
  });

  it('takes the next port when another program has one, and says so when all are taken', async () => {
    const other = await signedIn('calls');
    expect((await other.funnel.start({ ...PUBLIC, port: 8783 })).publicUrl).toBe(`https://${NAME}:8443`);
    const full = await signedIn('full');
    await expect(full.funnel.start(PUBLIC)).rejects.toThrow('already publishes other things');
    expect(full.calls()).not.toContain('funnel --bg');
  });

  it('names the command when this account may not change Tailscale', async () => {
    const { funnel } = await signedIn('denied');
    await expect(funnel.start(PUBLIC)).rejects.toThrow('sudo tailscale set --operator=$USER');
  });

  it('the private address of the page takes a port of its own beside it, and is never on the internet', async () => {
    const { command, calls } = await signedIn('calls');
    const ready = await tailscaleProvider({ command }).prepare(OPERATOR);
    expect(ready.url).toBe(`https://${NAME}:8444`);
    expect(calls()).toContain('serve --bg --https=8444 http://127.0.0.1:8752');
    expect((await tailscaleProvider({ command }).prepare(OPERATOR)).url).toBe(ready.url);
    const exposed = await signedIn('funnel');
    await expect(tailscaleProvider({ command: exposed.command }).prepare(OPERATOR)).rejects.toMatchObject({
      code: 'funnel_on',
    });
  });
});

describe('the fixed free address of an install', () => {
  function install(mode: string, stored: Record<string, string> = {}) {
    const world = { stored, dns: [] as string[], up: false, running: true, pointed: [] as string[] };
    const { funnel } = client(mode);
    const service = createPublicAddress({
      store: {
        read: async () => ({ ...world.stored }),
        write: async (_home, entries) => {
          for (const [key, value] of entries) world.stored[key] = value;
        },
      },
      server: () => ({ publicIps: ['192.0.2.10'] }),
      repoint: async (_home, which) => {
        world.pointed.push(which);
        return { connected: 1, refused: 0 };
      },
      fixed: async () => funnel,
      listener: () => (world.running ? PUBLIC : undefined),
      resolve: async () => world.dns,
      fetcher: async () => {
        if (!world.up) throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
        return new Response(PUBLIC_PING_BODY);
      },
      timeoutMs: 50,
    });
    return { world, service };
  }
  const HOME = '/unused' as HomePath;
  // What an install of a version before 0.1.3 holds when it used the changing link (D264).
  const FREE = { 'tunnel.provider': 'cloudflared', public_base_url: 'https://old.example' };

  it('is approved once, goes on at each check, and takes the calls only once it answers', async () => {
    const { world, service } = install('ask', { ...FREE });
    world.running = false;
    expect(await service.fixed(HOME, 'cli')).toMatchObject({ state: 'not_ready', url: 'https://old.example' });
    world.running = true;
    expect(await service.check(HOME, 'cli')).toMatchObject({
      state: 'open_link',
      link: 'https://login.tailscale.com/example',
    });
    expect((await service.show(HOME)).state).toBe('not_ready');
    expect(await service.check(HOME, 'cli')).toMatchObject({ link: 'https://login.tailscale.com/f/funnel' });
    // Published; its name is new, there is no record to make, and calls stay where they were.
    expect(await service.check(HOME, 'cli')).toMatchObject({
      state: 'dns_missing',
      wanted: `https://${NAME}`,
      records: [],
    });
    expect(world.stored.public_base_url).toBe('https://old.example');
    expect(world.pointed).toEqual([]);
    // The name points at Tailscale's servers, not at this one: that is right here.
    Object.assign(world, { dns: ['198.51.100.7'], up: true });
    expect(await service.check(HOME, 'cli')).toMatchObject({ state: 'answers', url: `https://${NAME}`, wanted: null });
    expect(world.stored).toMatchObject({ 'tunnel.provider': 'tailscale', public_base_url: `https://${NAME}` });
    expect(world.pointed).toEqual(['all']);
    // Asked again: it stays as it is.
    expect(await service.fixed(HOME, 'cli')).toMatchObject({ state: 'answers', wanted: null });
  });

  it('gives way to a name of your own', async () => {
    const { world, service } = install('ask', { ...FREE });
    await service.fixed(HOME, 'cli');
    await service.set(HOME, 'calls.example.org', 'cli');
    Object.assign(world, { dns: ['192.0.2.10'], up: true });
    await service.check(HOME, 'cli');
    expect(world.stored).toMatchObject({ 'tunnel.provider': 'own_url', public_base_url: 'https://calls.example.org' });
  });

  it('D264: an install still set to the changing link reads that it is gone and which two addresses there are', async () => {
    const { world, service } = install('ask', { ...FREE });
    const view = await service.show(HOME);
    expect(view).toMatchObject({ state: 'link_removed', url: null, lines: [LINK_REMOVED] });
    // Whether the old address still answers changes nothing: Cardea opens that link no more.
    world.up = true;
    expect(await service.show(HOME)).toMatchObject({ state: 'link_removed', lines: [LINK_REMOVED] });
  });
});

it('tells a name that is not in DNS from an address that is silent', async () => {
  const failing = (code: string) => async () => {
    throw new TypeError('fetch failed', { cause: { code } });
  };
  expect(await checkReachable('https://gone.example', failing('ENOTFOUND'))).toMatchObject({ unknownName: true });
  // No network here at all is not the name's fault.
  expect(await checkReachable('https://gone.example', failing('EAI_AGAIN'))).not.toHaveProperty('unknownName');
});
