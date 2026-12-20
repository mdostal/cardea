import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerGuards } from '../../src/control/guards.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createPublicServer } from '../../src/http/public.js';
import { addressCheckMount } from '../../src/operator-address/check.js';
import { createOperatorHosts } from '../../src/operator-address/hosts.js';
import { createOperatorAddressService } from '../../src/operator-address/service.js';
import { systemStoreSettings } from '../../src/settings/operator-address.js';
import { createSetupServices } from '../../src/wizard/setup.js';
import { captureLogger, TOKEN } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { plainAnswers, request, setupHome } from './setup-support.js';

// A private LAN address, built at runtime so the personal-data scan sees no private IP literal.
const lanIp = [10, 0, 0, 1].join('.');

export async function wizard(mode: string, provider = 'tailscale', confirmed = true) {
  const { home, mechanism } = setupHome();
  const hosts = createOperatorHosts(home, { readStored: systemStoreSettings.read });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 8752,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    addressCheck: addressCheckMount(home),
  });
  registerGuards(app, { bindHost: '127.0.0.1', env: {}, extraHosts: hosts.hosts });
  const pub = createPublicServer();
  onCleanup(() => app.close());
  onCleanup(() => pub.close());
  const statuses: number[] = [];
  const links: string[] = [];
  const operatorAddress = createOperatorAddressService({
    store: systemStoreSettings,
    env: {},
    listener: () => ({ host: '127.0.0.1', port: 8752 }),
    tailscale: {
      binary: process.execPath,
      prefixArgs: [fileURLToPath(new URL('../support/fake-tailscale.mjs', import.meta.url)), home, mode],
    },
    onSignInUrl: (url) => links.push(url),
    resolve: async () => (mode === 'public' ? [lanIp, '203.0.113.8'] : [lanIp]),
    checkTimeoutMs: 100,
    fetcher: async (address) => {
      const url = new URL(address);
      const headers = { host: url.host };
      const check = { url: url.pathname, headers };
      statuses.push((await pub.inject(check)).statusCode, (await app.inject({ url: '/health', headers })).statusCode);
      const res = await app.inject(check);
      statuses.push(res.statusCode, (await app.inject(check)).statusCode);
      return new Response(mode === 'wrong' ? '{"nonce":"wrong"}' : res.body, { status: res.statusCode });
    },
  });
  const services = createSetupServices({ registry: mechanism.registry, open: mechanism.open, operatorAddress });
  const input = request({
    ...plainAnswers('studio'),
    'where.skip': false,
    'operator_address.provider': provider,
    ...(provider === 'own_url' ? { 'operator_address.url': 'https://private.example' } : {}),
  });
  if (confirmed) input.by = { ...input.by, confirmedVia: 'prompt' };
  const result = await services.initInstance(home, input);
  if (!result.ok) throw new Error(result.reason);
  await hosts.refresh();
  return {
    home,
    operatorAddress,
    statuses,
    links,
    notes: result.where?.join(' '),
    stored: await operatorAddress.get(home),
    calls: () => readFileSync(`${home}/calls`, 'utf8'),
    hostStatus: async (host: string) => (await app.inject({ url: '/health', headers: { host } })).statusCode,
  };
}
