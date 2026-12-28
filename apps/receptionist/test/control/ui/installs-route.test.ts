// s29-org-menu (PANT-3663, D140): the company menu lists the other Cardeas of this computer, and adds an organisation,
// only for a browser on this computer whose session reaches the whole install. Any other caller learns nothing.
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect, it, onTestFinished } from 'vitest';
import { answers } from '../../../src/home/install-probe.js';
import { localAddress, openInstallsList } from '../../../src/home/installs-list.js';
import type { HomePath } from '../../../src/home/resolve.js';
import type { NewHome } from '../../../src/where/new-home.js';
import { exchange, initialised, operatorTokenOf, pair, signIn, uiServer } from './support.js';

async function listening(server: FastifyInstance): Promise<{ url: string; port: number }> {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { url: `http://127.0.0.1:${address.port}`, port: address.port };
}

const ask = (url: string, bearer: string, payload: object = {}, headers: Record<string, string> = {}) =>
  fetch(`${url}/api/v1/ui/installs`, {
    method: 'POST',
    headers: { origin: url, 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...headers },
    body: JSON.stringify(payload),
  });

/** Something answering on loopback, as a separate Cardea that runs would. */
async function awakeCardea(): Promise<{ port: number }> {
  const server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { port: address.port };
}

function listFor(home: HomePath) {
  return openInstallsList({ XDG_CONFIG_HOME: join(home, '..', 'account-config') }, home);
}

it('shows this computer the other Cardeas, and keeps its own entry current', async () => {
  const home = await initialised();
  const list = listFor(home);
  list.remember({ name: 'Example Other Org', address: localAddress(8762) });
  const app = uiServer(home, { installs: { list } });
  const { token } = await signIn(app, home);
  const { url, port } = await listening(app);

  const res = await ask(url, token);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.json()).toEqual({
    shown: true,
    here: { name: 'Example Studio', address: localAddress(port) },
    others: [{ name: 'Example Other Org', address: 'http://127.0.0.1:8762/' }],
    can_add: false,
  });
  expect(list.read().map((one) => one.address)).toContain(localAddress(port));
});

it('shows nothing to another device, a proxied request, a partial session, or when a code is always asked', async () => {
  const home = await initialised();
  const list = listFor(home);
  list.remember({ name: 'Example Other Org', address: localAddress(8762) });
  const app = uiServer(home, { installs: { list } });
  const { token } = await signIn(app, home);
  const { url } = await listening(app);
  const hidden = { shown: false };

  expect(await (await ask(url, token, {}, { 'x-forwarded-for': '203.0.113.7' })).json()).toEqual(hidden);
  const { code } = await pair(home, '--receptionist', 'annex');
  const partial = (await exchange(app, { code })).json().token as string;
  expect(await (await ask(url, partial)).json()).toEqual(hidden);
  expect(await (await ask(url, partial, { add: 'Example New Org' })).json()).toEqual(hidden);
  const strict = await listening(uiServer(home, { env: { CARDEA_UI_SIGN_IN: 'code' }, installs: { list } }));
  expect(await (await ask(strict.url, token)).json()).toEqual(hidden);

  expect((await ask(url, operatorTokenOf(home))).status).toBe(403);
  expect((await ask(url, token, {}, { origin: 'https://elsewhere.example.com' })).status).toBe(403);
  expect((await ask(url, token, { other: true })).status).toBe(400);
  // A hidden answer wrote nothing into the list either.
  expect(list.read()).toHaveLength(1);
});

it('adds an organisation on this computer, one at a time, with a name', async () => {
  const home = await initialised();
  const list = listFor(home);
  const asked: { name: string; port: number }[] = [];
  let release: () => void = () => {};
  const add = async (name: string, ownPort: number): Promise<NewHome> => {
    asked.push({ name, port: ownPort });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { state: 'ready', name, address: localAddress(8762), page: 'http://127.0.0.1:8762/ui/start' };
  };
  const app = uiServer(home, { installs: { list, add } });
  const { token } = await signIn(app, home);
  const { url, port } = await listening(app);

  expect(await (await ask(url, token)).json()).toMatchObject({ can_add: true });
  expect((await ask(url, token, { add: ' \n ' })).status).toBe(400);
  const first = ask(url, token, { add: 'Example  New\nOrg' });
  await expect.poll(() => asked.length).toBe(1);
  expect((await ask(url, token, { add: 'Example Second Org' })).status).toBe(429);
  release();
  expect(await (await first).json()).toEqual({
    shown: true,
    added: {
      state: 'ready',
      name: 'Example New Org',
      address: 'http://127.0.0.1:8762/',
      page: 'http://127.0.0.1:8762/ui/start',
    },
  });
  expect(asked).toEqual([{ name: 'Example New Org', port }]);
});

it('says so when this Cardea cannot add an organisation', async () => {
  const home = await initialised();
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  const { url } = await listening(app);
  expect(await (await ask(url, token)).json()).toMatchObject({ shown: true, others: [], can_add: false });
  expect((await ask(url, token, { add: 'Example New Org' })).status).toBe(404);
});

it('PANT-3702 says which separate Cardeas answer, after the list, and asks only the listed ones', async () => {
  const home = await initialised();
  const list = listFor(home);
  const awake = await awakeCardea();
  list.remember({ name: 'Example Awake Org', address: localAddress(awake.port) });
  list.remember({ name: 'Example Gone Org', address: localAddress(1) });
  const asked: string[] = [];
  const app = uiServer(home, {
    installs: {
      list,
      probe: async (address: string) => {
        asked.push(address);
        return answers(address);
      },
    },
  });
  const { token } = await signIn(app, home);
  const { url, port } = await listening(app);

  // Opening the menu does not wait for any probe.
  expect(await (await ask(url, token)).json()).toMatchObject({ shown: true });
  expect(asked).toEqual([]);
  expect(await (await ask(url, token, { check: true })).json()).toEqual({
    shown: true,
    running: { [localAddress(awake.port)]: true, 'http://127.0.0.1:1/': false },
  });
  // This Cardea is never asked about itself.
  expect(asked).not.toContain(localAddress(port));
  expect(asked.sort()).toEqual([localAddress(awake.port), 'http://127.0.0.1:1/'].sort());
  expect((await ask(url, token, { check: 'http://example.com/' })).status).toBe(400);
});

it('PANT-3702 removes a listed Cardea that does not answer, and only its entry', async () => {
  const home = await initialised();
  const list = listFor(home);
  const awake = await awakeCardea();
  list.remember({ name: 'Example Awake Org', address: localAddress(awake.port) });
  list.remember({ name: 'Example Gone Org', address: localAddress(1) });
  const app = uiServer(home, { installs: { list } });
  const { token } = await signIn(app, home);
  const { url, port } = await listening(app);
  await ask(url, token);

  const running = await ask(url, token, { forget: localAddress(awake.port) });
  expect(running.status).toBe(400);
  expect(((await running.json()) as { error: { message: string } }).error.message).toBe(
    'Example Awake Org is running now, so it stays on the list.',
  );
  expect((await ask(url, token, { forget: localAddress(port) })).status).toBe(410);
  expect((await ask(url, token, { forget: 'http://127.0.0.1:2/' })).status).toBe(410);

  const res = await ask(url, token, { forget: 'http://127.0.0.1:1/' });
  expect(await res.json()).toEqual({
    shown: true,
    others: [{ name: 'Example Awake Org', address: localAddress(awake.port) }],
  });
  expect(
    list
      .read()
      .map((one) => one.address)
      .sort(),
  ).toEqual([localAddress(awake.port), localAddress(port)].sort());
});

it('PANT-3702 checks and removes nothing for a caller that may not see the list', async () => {
  const home = await initialised();
  const list = listFor(home);
  list.remember({ name: 'Example Gone Org', address: localAddress(1) });
  let probed = 0;
  const probe = async () => {
    probed += 1;
    return false;
  };
  const app = uiServer(home, { installs: { list, probe } });
  const { token } = await signIn(app, home);
  const { url } = await listening(app);
  const hidden = { shown: false };
  const forget = { forget: 'http://127.0.0.1:1/' };

  for (const payload of [{ check: true }, forget]) {
    expect(await (await ask(url, token, payload, { 'x-forwarded-for': '203.0.113.7' })).json()).toEqual(hidden);
    const { code } = await pair(home, '--receptionist', 'annex');
    const partial = (await exchange(app, { code })).json().token as string;
    expect(await (await ask(url, partial, payload)).json()).toEqual(hidden);
    const strict = await listening(uiServer(home, { env: { CARDEA_UI_SIGN_IN: 'code' }, installs: { list, probe } }));
    expect(await (await ask(strict.url, token, payload)).json()).toEqual(hidden);
    // An API token is no way in: the API and MCP have no form of it.
    expect((await ask(url, operatorTokenOf(home), payload)).status).toBe(403);
  }
  expect(probed).toBe(0);
  expect(list.read()).toHaveLength(1);
});
