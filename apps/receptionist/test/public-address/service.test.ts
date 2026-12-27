// The public https address (PANT-2886): approved first, in use only once it answers, and the web server in front
// gets a certificate for that name alone.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { PUBLIC_PING_BODY } from '../../src/http/public.js';
import { readServerFacts, type ServerFacts } from '../../src/public-address/server.js';
import { createPublicAddress, originOf } from '../../src/public-address/service.js';
import { certificateGate } from '../../src/public-address/tls-gate.js';
import { CARDEA_PING_BODY } from '../../src/tunnel/check.js';
import { testHomeRoot } from '../support/test-home.js';

const HOME = '/unused' as HomePath;
const IP = '192.0.2.10';

function rig(opts: { stored?: Record<string, string>; server?: ServerFacts; dns?: string[]; body?: string } = {}) {
  const world = {
    stored: { ...opts.stored } as Record<string, string>,
    dns: opts.dns ?? [IP],
    body: opts.body as string | undefined,
    pointed: [] as string[],
  };
  const service = createPublicAddress({
    store: {
      read: async () => ({ ...world.stored }),
      write: async (_home, entries) => {
        for (const [key, value] of entries) world.stored[key] = value;
      },
    },
    server: () => opts.server,
    repoint: async (_home, which) => {
      world.pointed.push(which);
      return { connected: 1, refused: 0 };
    },
    resolve: async () => world.dns,
    fetcher: (async () => {
      if (world.body === undefined) throw new TypeError('fetch failed');
      return new Response(world.body);
    }) as typeof fetch,
    timeoutMs: 50,
  });
  return { world, service };
}

const onServer = { publicIps: [IP] };

describe('PANT-2886 the public https address', () => {
  it('asks for exactly the answer the public listener gives', () => {
    expect(CARDEA_PING_BODY).toBe(PUBLIC_PING_BODY);
  });

  it('names the DNS record, and moves calls only once the address answers', async () => {
    const { world, service } = rig({
      server: onServer,
      dns: [],
      stored: { 'tunnel.provider': 'cloudflared', public_base_url: 'https://old.example' },
    });
    const asked = await service.set(HOME, 'Calls.Example.org', 'cli');
    expect(asked).toMatchObject({
      state: 'dns_missing',
      wanted: 'https://calls.example.org',
      records: [{ type: 'A', name: 'calls.example.org', value: IP }],
    });
    expect(world.stored.public_base_url).toBe('https://old.example');

    world.dns = [IP];
    expect(await service.check(HOME, 'cli')).toMatchObject({ state: 'no_answer' });
    expect(world.pointed).toEqual([]);

    world.body = PUBLIC_PING_BODY;
    expect(await service.check(HOME, 'cli')).toMatchObject({
      state: 'answers',
      url: 'https://calls.example.org',
      wanted: null,
    });
    expect(world.stored).toMatchObject({ public_base_url: 'https://calls.example.org', 'tunnel.provider': 'own_url' });
    expect(world.pointed).toEqual(['all']);

    // A key pasted later: looking again connects the numbers still waiting.
    await service.check(HOME, 'cli');
    expect(world.pointed).toEqual(['all', 'unconnected']);
  });

  it('says so when the name points at another machine or something else answers', async () => {
    const wrong = rig({ server: onServer, dns: ['198.51.100.7'], body: PUBLIC_PING_BODY });
    expect((await wrong.service.set(HOME, 'calls.example.org', 'cli')).state).toBe('dns_wrong');
    expect(wrong.world.stored.public_base_url).toBeUndefined();
    const other = rig({ server: onServer, body: '<h1>Welcome</h1>' });
    expect((await other.service.set(HOME, 'calls.example.org', 'cli')).state).toBe('wrong_service');
    expect(other.world.stored.public_base_url).toBeUndefined();
  });

  it('refuses an address no certificate can be made for', async () => {
    for (const bad of ['192.0.2.10', 'http://calls.example.org', 'localhost', '[2001:db8::1]']) {
      expect(() => originOf(bad), bad).toThrow();
    }
    await expect(rig({ server: onServer }).service.set(HOME, 'calls.example.org:8443', 'cli')).rejects.toThrow(
      'no port',
    );
  });

  it('lets a certificate be made for the approved name and the one in use, and no other', async () => {
    const app = Fastify();
    let stored: Record<string, string> = {};
    certificateGate(HOME, async () => stored).register(app);
    const ask = async (domain: string) => (await app.inject(`/_cardea/certificate?domain=${domain}`)).statusCode;
    expect(await ask('calls.example.org')).toBe(404);
    stored = { 'public_address.wanted': 'https://calls.example.org' };
    expect(await ask('CALLS.example.org')).toBe(200);
    expect(await ask('evil.example')).toBe(404);
    expect(await ask('')).toBe(404);
    stored = { public_base_url: 'https://random.trycloudflare.example', 'tunnel.provider': 'cloudflared' };
    expect(await ask('random.trycloudflare.example')).toBe(404);
    await app.close();
  });

  it('knows a server by the file the installer wrote, and nothing else', () => {
    const file = join(testHomeRoot(), 'server.json');
    expect(readServerFacts(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ public_ips: [], ssh: 'admin' }));
    expect(readServerFacts(file, () => [IP])).toEqual({ publicIps: [IP], sshUser: 'admin' });
    writeFileSync(file, JSON.stringify({ public_ips: ['not an address'] }));
    expect(readServerFacts(file)).toBeUndefined();
  });
});
