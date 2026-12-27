// D110 (PANT-3397): a signed-in person approves or refuses a waiting change and gives the model's key in the
// browser. Nobody else can: not the operator token, an API token, another origin, or a session for another
// receptionist. What needs a code or key typed at the terminal still waits for it, and a key is never given back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { cliServices } from '../../../src/cli/services.js';
import { withApprovalsStore } from '../../../src/control/approvals/store.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { terminalOnly } from '../../../src/control/ui/person-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { secretsPath } from '../../../src/home/token.js';
import { operations } from '../../../src/operations/index.js';
import { openStore } from '../../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../../src/store/system-store.js';
import { cardea } from '../../cli/helpers.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const KEY = 'SENTINEL-BROWSER-KEY-000000000000';

const poster =
  (app: FastifyInstance) =>
  (path: string, bearer: string, payload: unknown, origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/${path}`,
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload: payload as object,
    });

const levelOf = async (home: HomePath) =>
  JSON.parse((await cardea({ CARDEA_HOME: home }, 'settings', 'show', 'studio', '--json')).out) as unknown;

/** Asks for a protected change over the API and returns the approval's id. */
async function asked(post: ReturnType<typeof poster>, bearer: string): Promise<string> {
  const res = await post('operations/settings.set', bearer, {
    slug: 'studio',
    key: 'recording.audio_default',
    value: 'true',
  });
  expect(res.statusCode, res.body).toBe(202);
  return res.json().data.pending_approval.id as string;
}

it('a signed-in person sees, refuses and approves a change; nobody else can', async () => {
  const home = await initialised();
  const app = uiServer(home);
  const post = poster(app);
  const { token, id: session } = await signIn(app, home);
  const operator = operatorTokenOf(home);
  const before = await levelOf(home);

  const first = await asked(post, operator);
  // The operator token and MCP's bearer are for clients; another origin is another page.
  expect((await post('ui/approval', operator, { id: first, decision: 'approve' })).statusCode).toBe(403);
  expect(
    (await post('ui/approval', token, { id: first, decision: 'approve' }, 'https://outside.invalid')).statusCode,
  ).toBe(403);
  expect((await post('ui/approval', token, { id: first, decision: 'approve', yes: true })).statusCode).toBe(400);
  // A session paired for the other receptionist only.
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  for (const decision of ['show', 'approve', 'refuse']) {
    expect((await post('ui/approval', other, { id: first, decision })).statusCode, decision).toBe(403);
  }
  expect(await levelOf(home)).toEqual(before);

  const shown = await post('ui/approval', token, { id: first, decision: 'show' });
  expect(shown.json()).toMatchObject({
    terminal_only: false,
    summary: expect.stringContaining('calls with Example Studio'),
  });
  expect((await post('ui/approval', token, { id: first, decision: 'refuse' })).json()).toEqual({ refused: true });
  expect((await post('ui/approval', token, { id: first, decision: 'approve' })).statusCode).toBe(400);
  expect(await levelOf(home)).toEqual(before);

  const second = await asked(post, operator);
  // Two clicks at once apply it once.
  const both = await Promise.all([1, 2].map(() => post('ui/approval', token, { id: second, decision: 'approve' })));
  expect(both.map((one) => one.statusCode).sort()).toEqual([200, 400]);
  expect(await levelOf(home)).not.toEqual(before);
  const record = await withApprovalsStore(home, (store) => store.get(second));
  expect(record?.status).toBe('applied');
  // Audited with the browser session that decided.
  const store = await openStore(join(home, INSTANCE_DB), {
    applicationId: REGISTRY_APPLICATION_ID,
  });
  try {
    const row = await store.get<{ approver: string }>(
      "select approver from system_audit where kind = 'approval_applied' and approval_id = ?",
      [second],
    );
    expect(row?.approver).toBe(session);
  } finally {
    await store.close();
  }
});

it('what needs a code, a key or an admin at the terminal is not approved in the browser', async () => {
  const services = cliServices();
  const only = operations.operations
    .filter((op) => op.class === 'approval_required' && op.scopes.includes('admin'))
    .filter((op) => {
      try {
        return terminalOnly(op, {}, services);
      } catch {
        return true;
      }
    })
    .map((op) => op.name);
  expect(only).toEqual(
    expect.arrayContaining([
      'token.rotate',
      'receptionist.remove',
      'update.apply',
      'where.move',
      'receptionist.backup',
    ]),
  );
  expect(terminalOnly(operations.get('desk.rules.set'), {}, services)).toBe(true);
  expect(terminalOnly(undefined, {}, services)).toBe(true);

  const home = await initialised();
  const app = uiServer(home);
  const post = poster(app);
  const { token } = await signIn(app, home);
  const port = createTerminalApprovals({ home, ops: operations, services });
  const pending = await port.request({ operation: 'token.rotate', input: {}, summary: 'Rotate.', surface: 'mcp' });
  expect((await post('ui/approval', token, { id: pending.id, decision: 'show' })).json().terminal_only).toBe(true);
  const refused = await post('ui/approval', token, { id: pending.id, decision: 'approve' });
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, expect.stringContaining('terminal')]);
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);
});

it('a signed-in person gives the model key; it is stored and never given back or logged', async () => {
  const home = await initialised();
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log });
  const post = poster(app);
  const { token } = await signIn(app, home);
  const choices = (await post('ui/model', token, {})).json().providers as { adapter: string; recommended: boolean }[];
  expect(choices[0]?.recommended).toBe(true);
  expect(choices.map((one) => one.adapter)).toContain('llm.openai-compatible');

  const body = {
    adapter: 'llm.openai-compatible',
    settings: { model: 'none', baseUrl: 'http://127.0.0.1:9/v1' },
    keys: { API_KEY: KEY },
  };
  expect((await post('ui/model', operatorTokenOf(home), body)).statusCode).toBe(403);
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  expect((await post('ui/model', other, body)).statusCode).toBe(403);
  const forged = await post('ui/model', token, { ...body, keys: { API_KEY: `${KEY}\nCARDEA_OPERATOR_TOKEN=x` } });
  expect(forged.statusCode).toBe(400);
  expect(forged.body).not.toContain(KEY);
  expect(readFileSync(secretsPath(home), 'utf8')).not.toContain(KEY);

  const stored = await post('ui/model', token, body);
  expect(stored.statusCode, stored.body).toBe(200);
  expect(stored.json()).toMatchObject({ stored: true, answers: false });
  expect(readFileSync(secretsPath(home), 'utf8')).toContain(KEY);
  for (const text of [
    stored.body,
    JSON.stringify(lines),
    (await post('ui/model', token, {})).body,
    (await post('operations/settings.install.show', token, {})).body,
  ]) {
    expect(text).not.toContain(KEY);
  }
});
