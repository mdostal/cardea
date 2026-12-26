// PANT-3542: a request waits a day (a setting, 15 minutes to 7 days), an expired one stays under "Ran out" for 30
// days and can be asked again by a person only, a changed target shows both values before it is approved, and
// several requests from one helper are approved together while each is recorded on its own.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { createApprovalStore, RAN_OUT_KEPT_MS } from '../../src/control/approvals/store.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import type { HomePath } from '../../src/home/resolve.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { INSTALL_APPROVAL_WAIT_MINUTES } from '../../src/settings/approval-wait.js';
import { parseInstallSetting } from '../../src/settings/install.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './ui/support.js';

const HOUR = 60 * 60 * 1000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function registry() {
  const home = mkdtempSync(join(tmpdir(), 'cardea-approvals-wait-')) as HomePath;
  dirs.push(home);
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  await migrate(store, REGISTRY_MIGRATIONS);
  const setInstallSetting = vi.fn(async (_home: HomePath, input: { key: string }) => ({
    ok: true as const,
    setting: input.key,
    changed: true,
  }));
  const services = { setInstallSetting } as unknown as OperationServices;
  let clock = Date.parse('2026-12-25T09:00:00Z');
  const approvals = createTerminalApprovals({
    home,
    ops: operations,
    services,
    store: createApprovalStore(store, () => clock),
    now: () => clock,
  });
  const ask = (value: string) =>
    approvals.request({
      operation: 'settings.install.set',
      receptionistSlug: null,
      input: { key: 'public_base_url', value },
      summary: 'Run settings.install.set (public_base_url).',
      surface: 'mcp',
      requester: 'mcp:tok_helper',
    });
  return {
    store,
    approvals,
    ask,
    setInstallSetting,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('the wait setting', () => {
  it('is a whole number of minutes from 15 minutes to 7 days, a day by default', () => {
    expect(INSTALL_APPROVAL_WAIT_MINUTES).toMatchObject({ default: 1440, min: 15, max: 10080 });
    expect(parseInstallSetting('approvals.wait_minutes', '15').value).toBe('15');
    expect(parseInstallSetting('approvals.wait_minutes', '10080').value).toBe('10080');
    for (const bad of ['14', '10081', '60.5', 'a day', ''])
      expect(() => parseInstallSetting('approvals.wait_minutes', bad), bad).toThrow(/15 to 10080/);
  });
});

describe('a request waits a day (fake clock)', () => {
  it('can be approved 20 hours later', async () => {
    const { approvals, ask, advance, setInstallSetting } = await registry();
    const pending = await ask('https://later.example');
    advance(20 * HOUR);
    const result = await approvals.approve(pending.id, 'operator');
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(setInstallSetting).toHaveBeenCalledOnce();
  });

  it('is refused after 24 hours, and then waits under Ran out', async () => {
    const { approvals, ask, advance, setInstallSetting } = await registry();
    const pending = await ask('https://late.example');
    advance(24 * HOUR);
    expect(await approvals.approve(pending.id, 'operator')).toMatchObject({ ok: false, reason: 'expired' });
    expect(setInstallSetting).not.toHaveBeenCalled();
    expect((await approvals.ranOut()).map((one) => one.id)).toEqual([pending.id]);
  });

  it('honours the wait setting read when it is asked', async () => {
    const { store, approvals, ask, advance } = await registry();
    await store.run(
      "insert into install_settings (key, value, updated_at) values ('approvals.wait_minutes', '15', ?)",
      [new Date().toISOString()],
    );
    const pending = await ask('https://short.example');
    advance(16 * 60 * 1000);
    expect(await approvals.approve(pending.id, 'operator')).toMatchObject({ ok: false, reason: 'expired' });
  });
});

describe('Ask again', () => {
  it('makes a new request that still needs approving; the old one is never applied', async () => {
    const { approvals, ask, advance, setInstallSetting } = await registry();
    const old = await ask('https://again.example');
    advance(25 * HOUR);
    const again = await approvals.askAgain(old.id, 'operator');
    if (!again.ok) throw new Error(again.message);
    expect(again.approval).toMatchObject({ status: 'pending', operation: 'settings.install.set' });
    expect(again.approval.id).not.toBe(old.id);
    expect(again.approval.requester).toBe('mcp:tok_helper');
    expect(setInstallSetting).not.toHaveBeenCalled();
    expect(await approvals.ranOut()).toEqual([]);
    expect((await approvals.list()).map((one) => one.id)).toEqual([again.approval.id]);
    expect(await approvals.askAgain(old.id, 'operator')).toMatchObject({ ok: false });
    expect(await approvals.approve(old.id, 'operator')).toMatchObject({ ok: false });
    expect(setInstallSetting).not.toHaveBeenCalled();

    const applied = await approvals.approve(again.approval.id, 'operator');
    expect(applied.ok).toBe(true);
    expect(setInstallSetting).toHaveBeenCalledOnce();
  });

  it('refuses a request that did not run out, and one that ran out more than 30 days ago', async () => {
    const { approvals, ask, advance } = await registry();
    const open = await ask('https://open.example');
    expect(await approvals.askAgain(open.id, 'operator')).toMatchObject({ ok: false, reason: 'not_ran_out' });
    advance(24 * HOUR + RAN_OUT_KEPT_MS);
    expect(await approvals.askAgain(open.id, 'operator')).toMatchObject({ ok: false, reason: 'gone' });
    expect(await approvals.ranOut()).toEqual([]);
  });

  it('is never an operation, an API route or an MCP tool (D41)', () => {
    expect(operations.operations.some((op) => /ask.?again/i.test(op.name))).toBe(false);
    expect(EXCLUSIONS.find((one) => one.name === 'ask-again')).toMatchObject({ cli: true, api: false, mcp: false });
  });
});

const poster = (app: FastifyInstance) => (path: string, bearer: string, payload: unknown) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/${path}`,
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
    payload: payload as object,
  });

async function setAsked(post: ReturnType<typeof poster>, bearer: string, slug: string, key: string, value: string) {
  const res = await post('operations/settings.set', bearer, { slug, key, value });
  expect(res.statusCode, res.body).toBe(202);
  return res.json().data.pending_approval.id as string;
}

async function auditOf(home: HomePath, ids: string[]) {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    const rows = await store.all<{ approval_id: string }>(
      `select approval_id from system_audit where kind = 'approval_applied' and approval_id in (${ids.map(() => '?').join(',')})`,
      ids,
    );
    return rows.map((row) => row.approval_id);
  } finally {
    await store.close();
  }
}

async function runOut(home: HomePath, id: string) {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await store.run('update approvals set expires_at = ? where id = ?', [Date.now() - 1000, id]);
  } finally {
    await store.close();
  }
}

describe('in the browser', () => {
  it('approves eleven requests from one helper in one go, each recorded on its own', async () => {
    const home = await initialised();
    const app = uiServer(home);
    const post = poster(app);
    const { token } = await signIn(app, home);
    const operator = operatorTokenOf(home);
    const changes: [string, string][] = [
      ['recording.audio_default', 'true'],
      ['notices.include_summary', 'true'],
      ['notices.include_brief', 'true'],
      ['meetings.display_name', 'Front desk'],
      ['meetings.opening_line', 'Hello, this is the front desk.'],
      ['meetings.max_minutes', '30'],
    ];
    const ids: string[] = [];
    for (const slug of ['studio', 'annex'])
      for (const [key, value] of changes) ids.push(await setAsked(post, operator, slug, key, value));
    const eleven = ids.slice(0, 11);

    // Only a signed-in person approves; the token that asked cannot, and an id twice is refused.
    expect((await post('ui/approval', operator, { ids: eleven, decision: 'approve_all' })).statusCode).toBe(403);
    expect(
      (await post('ui/approval', token, { ids: [eleven[0], eleven[0]], decision: 'approve_all' })).statusCode,
    ).toBe(400);

    const res = await post('ui/approval', token, { ids: eleven, decision: 'approve_all' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().approved).toBe(11);
    expect(res.json().results).toHaveLength(11);
    expect((await auditOf(home, eleven)).sort()).toEqual([...eleven].sort());
    // The twelfth still waits on its own.
    const shown = await post('ui/approval', token, { id: ids[11], decision: 'show' });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json().asked_by).toMatch(/^token:/);
  });

  it('shows both values of a changed target and does not apply it silently', async () => {
    const home = await initialised();
    const app = uiServer(home);
    const post = poster(app);
    const { token } = await signIn(app, home);
    const id = await setAsked(post, operatorTokenOf(home), 'studio', 'meetings.display_name', 'Asked name');
    const changed = await cliServices().setSetting(
      home,
      { slug: 'studio' as never, key: 'meetings.display_name', value: 'Changed meanwhile' },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    expect(changed.ok).toBe(true);

    const shown = (await post('ui/approval', token, { id, decision: 'show' })).json();
    expect(shown.changed).toMatchObject({ name: 'meetings.display_name (studio)', now: 'Changed meanwhile' });
    expect(shown.changed.text).toContain('"Changed meanwhile"');
    const silent = await post('ui/approval', token, { id, decision: 'approve' });
    expect(silent.statusCode).toBe(400);
    expect(silent.json().error.message ?? silent.body).toContain('was changed since this was asked');
    expect(await auditOf(home, [id])).toEqual([]);
    expect((await post('ui/approval', token, { ids: [id], decision: 'approve_all' })).statusCode).toBe(400);

    const seen = await post('ui/approval', token, { id, decision: 'approve', changed_seen: true });
    expect(seen.statusCode, seen.body).toBe(200);
    expect(await auditOf(home, [id])).toEqual([id]);
  });

  it('asks again for a person only: the operator token and an API token are refused', async () => {
    const home = await initialised();
    const app = uiServer(home);
    const post = poster(app);
    const { token } = await signIn(app, home);
    const operator = operatorTokenOf(home);
    const old = await setAsked(post, operator, 'studio', 'recording.audio_default', 'true');
    await runOut(home, old);

    expect((await post('ui/approval', operator, { id: old, decision: 'ask_again' })).statusCode).toBe(403);
    expect((await post('operations/approvals.ask_again', operator, { id: old })).statusCode).toBe(404);
    const listed = await post('operations/approvals.ran_out', operator, {});
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().data.approvals.map((one: { id: string }) => one.id)).toEqual([old]);

    const again = await post('ui/approval', token, { id: old, decision: 'ask_again' });
    expect(again.statusCode, again.body).toBe(200);
    const fresh = again.json().id as string;
    expect(fresh).not.toBe(old);
    expect(await auditOf(home, [old, fresh])).toEqual([]);
    expect((await post('ui/approval', token, { id: old, decision: 'ask_again' })).statusCode).toBe(400);
    expect((await post('ui/approval', token, { id: fresh, decision: 'show' })).statusCode).toBe(200);
  });
});
