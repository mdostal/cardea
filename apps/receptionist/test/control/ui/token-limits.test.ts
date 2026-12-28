// UI.31: a browser's `ui` token holds read, read_sensitive and write only. It cannot run an
// approval-required (admin) operation, and a revoked session stops working on the next request.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listUiSessions, secretsPath } from '../../../src/home/token.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { cardea } from '../../cli/helpers.js';
import { initialised, operatorTokenOf, signIn, uiServer } from './support.js';

const call = (token: string, name: string, input: unknown = {}) => ({
  method: 'POST' as const,
  url: `/api/v1/operations/${name}`,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  payload: JSON.stringify(input),
});

describe('UI.31 ui token limits', () => {
  it('ui token cannot approve', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const { token } = await signIn(server, home);
    const secrets = readFileSync(secretsPath(home), 'utf8');

    expect(listUiSessions(home)[0]?.scopes).toEqual(['read', 'read_sensitive', 'write']);
    for (const name of ['token.rotate', 'phone_agent.remove']) {
      const response = await server.inject(call(token, name, { confirm: 'rotate the operator token' }));
      expect(response.statusCode, name).toBe(403);
      expect(response.json().error.code).toBe('approval_required');
    }
    expect(readFileSync(secretsPath(home), 'utf8')).toBe(secrets);
    for (const bearer of [token, operatorTokenOf(home)])
      expect((await server.inject(call(bearer, 'init'))).statusCode).toBe(404);
    expect((await server.inject(call(operatorTokenOf(home), 'token.rotate'))).statusCode).toBe(400);

    // What the session may do, it can.
    const list = await server.inject(call(token, 'ui.sessions.list'));
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ data: { sessions: [{ device: 'Test phone' }] }, untrusted: {} });
  });

  it('revoke takes effect at once', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await signIn(server, home);
    const laptop = await signIn(server, home);
    const status = (token: string) =>
      server.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${token}` } });
    expect((await status(phone.token)).statusCode).toBe(200);

    // From the terminal, with the running server untouched.
    const run = await cardea({ CARDEA_HOME: home }, 'ui', 'sessions', 'revoke', phone.id, '--yes');
    expect(run.exitCode, run.err).toBe(0);
    expect((await status(phone.token)).statusCode).toBe(401);
    expect((await status(laptop.token)).statusCode).toBe(200);

    // From the browser: the exact confirmation text first, then the call goes through.
    const asked = await server.inject(call(laptop.token, 'ui.sessions.revoke', { id: laptop.id }));
    expect(asked.statusCode).toBe(409);
    const { confirm } = asked.json().error as { code: string; confirm: string };
    expect(asked.json().error.code).toBe('confirm_required');
    expect(confirm).toContain(laptop.id);
    const done = await server.inject(call(laptop.token, 'ui.sessions.revoke', { id: laptop.id, confirm }));
    expect(done.statusCode).toBe(200);
    expect((await status(laptop.token)).statusCode).toBe(401);
    expect(listUiSessions(home)).toEqual([]);

    const store = await openSystemStore(home);
    try {
      expect((await store.listSystemAudit()).filter((row) => row.kind === 'ui_session_revoked')).toHaveLength(2);
    } finally {
      await store.close();
    }
  });
});
