// C4.61: in the running service the card and the endpoint exist under the receptionist's own route on
// the public listener and nowhere else. The root paths are those of the unchanged isolation test
// `test/control/mcp-http.test.ts` > "no a2a route on either listener".
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { A2A_CHANNEL_ID } from '../../../../src/adapters/channel/a2a/settings.js';
import { cliServices, cliStartService } from '../../../../src/cli/services.js';
import { initInstance } from '../../../../src/core/init.js';

import type { HomePath } from '../../../../src/home/resolve.js';
import { createTokenReader, secretsPath } from '../../../../src/home/token.js';
import type { ChannelsServices } from '../../../../src/operations/types.js';
import type { Slug } from '../../../../src/store/slug.js';
import { captureLogger } from '../../../http/support.js';
import { onCleanup } from '../../../store/fixtures.js';
import { message } from './rig.js';

const STUDIO = 'studio' as Slug;
const ADDRESS = 'https://desk.example.com';
const BY = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
const ROOT_PATHS = ['/.well-known/agent-card.json', '/.well-known/agent.json', '/a2a', '/a2a/v1', '/api/v1/a2a'];

describe('C4.61 the A2A routes', () => {
  it('served only under the bound route', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-a2a-routes-')) as HomePath;
    const made = await initInstance(home, { slug: STUDIO, brand: 'Example Studio', blurb: 'Design consulting.' });
    expect(made.ok).toBe(true);
    const services = cliServices({});
    const channels = services.channels as ChannelsServices;
    const connected = await channels.connect(
      home,
      { slug: STUDIO, adapter: A2A_CHANNEL_ID, settings: { name: 'Example Studio desk' }, secrets: new Map() },
      BY,
    );
    expect(connected.ok).toBe(true);
    await services.setInstallSetting(home, { key: 'public_base_url', value: ADDRESS }, BY);
    const operatorToken = await createTokenReader(secretsPath(home))();

    // Started as `cardea start` does it.
    const service = await cliStartService(
      {},
      {
        logger: captureLogger().log,
        hooks: [],
        listen: { operator: { host: '127.0.0.1', port: 0 }, public: { host: '127.0.0.1', port: 0 } },
      },
    )(home);
    onCleanup(() => service.close());

    const agents = services.agentPeers as NonNullable<typeof services.agentPeers>;
    const { card } = await agents.list(home, STUDIO);
    expect(card).toMatch(/^https:\/\/desk\.example\.com\/hooks\/[^/]+\/agent-card$/);
    const cardPath = new URL(card as string).pathname;
    const endpointPath = cardPath.replace(/agent-card$/, 'a2a');

    const served = await fetch(`${service.publicUrl}${cardPath}`);
    expect(served.status).toBe(200);
    expect(await served.json()).toMatchObject({ name: 'Example Studio desk', url: `${ADDRESS}${endpointPath}` });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: message('Hi.') } });
    const post = (url: string, token?: string) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        body,
      });
    expect((await post(`${service.publicUrl}${endpointPath}`)).status).toBe(401);
    // The operator's token is not a peer's.
    expect((await post(`${service.publicUrl}${endpointPath}`, operatorToken)).status).toBe(401);

    const added = await agents.add(home, { slug: STUDIO, label: 'Example agent' }, BY);
    if (!added.ok) throw new Error(added.reason);
    const token = await agents.makeToken(home, { slug: STUDIO, peer: added.peer.id }, BY);
    if (!token.ok) throw new Error(token.reason);
    const answered = await post(`${service.publicUrl}${endpointPath}`, token.token);
    expect(answered.status).toBe(200);
    // Connected for the operator only: a peer gets a task that says no, and no model is asked.
    expect(await answered.json()).toMatchObject({ result: { kind: 'task', status: { state: 'rejected' } } });

    // Each path with the other method, another route id, the root paths, and everything on the operator listener.
    const elsewhere = [...ROOT_PATHS, '/agent-card', cardPath.replace(/hooks\/[^/]+/, `hooks/${'a'.repeat(22)}`)];
    for (const path of elsewhere) {
      expect((await fetch(`${service.publicUrl}${path}`)).status, `public GET ${path}`).toBe(404);
      expect((await post(`${service.publicUrl}${path}`, token.token)).status, `public POST ${path}`).toBe(404);
    }
    expect((await fetch(`${service.publicUrl}${endpointPath}`)).status).toBe(404);
    expect((await post(`${service.publicUrl}${cardPath}`, token.token)).status).toBe(404);
    for (const path of [...elsewhere, cardPath, endpointPath]) {
      const got = await fetch(`${service.operatorUrl}${path}`, {
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(got.status, `operator GET ${path}`).toBe(404);
      expect((await post(`${service.operatorUrl}${path}`, operatorToken)).status, `operator POST ${path}`).toBe(404);
    }

    // Disconnected, the route leads nowhere.
    expect((await channels.disconnect(home, { slug: STUDIO, adapter: A2A_CHANNEL_ID }, BY)).ok).toBe(true);
  });
});
