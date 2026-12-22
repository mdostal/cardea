// S12.04 (s12-phone-pairing): a phone is a browser session. Revoking it through `ui.sessions.revoke`,
// on the CLI, the operator API or MCP, refuses its next API call and deletes its push subscription in
// the same write; an expired session's subscription is never handed out and is dropped on the next write.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  createUiSession,
  listUiSessions,
  setUiSessionPush,
  UI_SESSIONS_FILE,
  uiPushSubscriptions,
} from '../../src/home/token.js';
import { revokeSentence } from '../../src/operations/ops/ui.js';
import { cardea } from '../cli/helpers.js';
import { exchange, initialised, operatorTokenOf, pair, uiServer } from '../control/ui/support.js';
import { mcpClient } from '../support/control-clients.js';

const ENDPOINT = 'https://push.example.test/send/phone-0001';
const subscription = { endpoint: ENDPOINT, keys: { p256dh: 'BPublicKeySample', auth: 'AuthSample' } };

const status = (server: ReturnType<typeof uiServer>, token: string) =>
  server.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${token}` } });

const call = (token: string, name: string, input: unknown) => ({
  method: 'POST' as const,
  url: `/api/v1/operations/${name}`,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  payload: JSON.stringify(input),
});

async function subscribedPhone(server: ReturnType<typeof uiServer>, home: HomePath) {
  const { code } = await pair(home);
  const response = await exchange(server, { code, device: 'Phone', installed: true });
  expect(response.statusCode).toBe(200);
  const { token, id } = response.json() as { token: string; id: string };
  expect(setUiSessionPush(home, id, subscription)).toBe(true);
  expect(uiPushSubscriptions(home).map((s) => s.id)).toEqual([id]);
  expect(listUiSessions(home).find((s) => s.id === id)).toMatchObject({ installed: true, push: true });
  expect((await status(server, token)).statusCode).toBe(200);
  return { token, id };
}

function expectGone(home: HomePath, id: string) {
  expect(listUiSessions(home).map((s) => s.id)).not.toContain(id);
  expect(uiPushSubscriptions(home)).toEqual([]);
  expect(readFileSync(join(home, UI_SESSIONS_FILE), 'utf8')).not.toContain(ENDPOINT);
}

describe('S12.04 revoking a phone session deletes its push subscription', () => {
  it('over the CLI', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await subscribedPhone(server, home);
    const run = await cardea({ CARDEA_HOME: home }, 'ui', 'sessions', 'revoke', phone.id, '--yes');
    expect(run.exitCode, run.err).toBe(0);
    expect((await status(server, phone.token)).statusCode).toBe(401);
    expectGone(home, phone.id);
  });

  it('over the operator API', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await subscribedPhone(server, home);
    const done = await server.inject(
      call(operatorTokenOf(home), 'ui.sessions.revoke', { id: phone.id, confirm: revokeSentence(phone.id) }),
    );
    expect(done.statusCode, done.body).toBe(200);
    expect((await status(server, phone.token)).statusCode).toBe(401);
    expectGone(home, phone.id);
  });

  it('over MCP', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await subscribedPhone(server, home);
    const mcp = mcpClient({ home, services: cliServices() }, { scopes: ['read', 'write'] });
    const done = await mcp.callTool('ui.sessions.revoke', { id: phone.id, confirm: revokeSentence(phone.id) });
    expect(done.status, done.error).toBe(200);
    expect((await status(server, phone.token)).statusCode).toBe(401);
    expectGone(home, phone.id);
  });

  it('an expired session never hands out its subscription, and the next write drops it', async () => {
    const home = await initialised();
    const start = new Date('2026-12-01T09:00:00.000Z');
    const { session } = createUiSession(home, { receptionists: [], device: 'Phone', remember: false }, start);
    expect(setUiSessionPush(home, session.id, subscription, start)).toBe(true);
    const later = new Date(start.getTime() + 13 * 60 * 60 * 1000);
    expect(uiPushSubscriptions(home, later)).toEqual([]);
    expect(setUiSessionPush(home, session.id, subscription, later)).toBe(false);
    expect(readFileSync(join(home, UI_SESSIONS_FILE), 'utf8')).not.toContain(ENDPOINT);
  });

  it('the session list says whether a subscription exists, never what it is', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await subscribedPhone(server, home);
    const list = await server.inject(call(operatorTokenOf(home), 'ui.sessions.list', {}));
    expect(list.statusCode).toBe(200);
    expect(list.json().data.sessions).toEqual([
      expect.objectContaining({ id: phone.id, device: 'Phone', installed: true, push: true }),
    ]);
    expect(list.body).not.toContain(ENDPOINT);
    expect(list.body).not.toContain('AuthSample');
  });
});
