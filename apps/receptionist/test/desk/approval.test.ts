// S13.16 (PANT-3239, D41, D93, D103): a desk rule change is proposed on the CLI, the operator API or MCP,
// and applies only when a person types the one-time code back at the terminal. Wrong codes, replays,
// stale bases and foreign destinations are rejected and audited; a limited token is refused everywhere.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { registerGuards } from '../../src/control/guards.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { MCP_UNTRUSTED_PREFACE } from '../../src/control/untrusted.js';
import { readDeskRules } from '../../src/desk/store.js';
import { createTokenRecord, createTokenResolver, readOperatorToken } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { bearer, captureLogger } from '../http/support.js';
import { onCleanup, settingsHome } from '../settings/helpers.js';

const openInstance = (home: string) => openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });

const PROPOSAL = {
  rules: [
    { id: 'scams', when: { verdict: 'suspect' }, to: 'front', category: 'scam' },
    { id: 'leads', when: { source: 'linkedin', class: 'lead' }, to: 'studio', category: 'lead' },
  ],
  default: 'front',
};

async function desk() {
  const h = await settingsHome();
  await h.add('front');
  const operatorToken = readOperatorToken(h.home).reveal();
  const services = { ...h.service } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const deps = { home: h.home, services, approvals };
  const control = Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, { bindHost: '127.0.0.1', env: {} });
      await app.register(createApiPlugin(operations, deps));
    },
    { [Symbol.for('skip-override')]: true },
  );
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: {
      readToken: async () => operatorToken,
      resolveBearer: createTokenResolver(h.home),
      listReceptionists: async () => [],
    },
    control,
  });
  await app.ready();
  onCleanup(() => app.close());
  const mcp = createMcpServer(operations, deps, { scope: 'full' });
  onCleanup(() => mcp.close());

  const api = async (name: string, payload: Record<string, unknown>, token = operatorToken) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: { ...bearer(token), 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });
    return { status: res.statusCode, body: res.json() };
  };
  const mcpCall = async (name: string, args: Record<string, unknown>) => {
    const result = await mcp.callTool(name, args);
    const text = result.content[0]?.text ?? '{}';
    return JSON.parse(text.startsWith(MCP_UNTRUSTED_PREFACE) ? text.slice(MCP_UNTRUSTED_PREFACE.length + 1) : text);
  };

  /** Proposes from one surface and returns the approval id. */
  async function propose(surface: 'cli' | 'api' | 'mcp', baseRevision = 0, proposal: unknown = PROPOSAL) {
    const input = { base_revision: baseRevision, proposal };
    if (surface === 'cli') {
      const file = join(h.home, `proposal-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file, JSON.stringify(proposal));
      const res = await h.run([
        'desk',
        'rules',
        'set',
        '--base-revision',
        String(baseRevision),
        '--file',
        file,
        '--json',
      ]);
      expect(res.err).toBe('');
      return JSON.parse(res.out).pending_approval.id as string;
    }
    const body =
      surface === 'api'
        ? await api('desk.rules.set', input).then((res) => {
            expect(res.status).toBe(202);
            return res.body;
          })
        : await mcpCall('desk.rules.set', input);
    return body.data.pending_approval.id as string;
  }

  /** The person at the terminal: types back the code shown, or `typed` instead. */
  const approve = (id: string, typed?: string) => {
    const asked: string[] = [];
    return h
      .run(['approve', id], {
        isTerminal: true,
        ask: async (question: string) => {
          asked.push(question);
          if (typed !== undefined) return typed;
          return /Approval code: ([A-Z0-9]{3}-[A-Z0-9]{3})/.exec(question)?.[1]?.toLowerCase().replace('-', ' ') ?? '';
        },
      })
      .then((res) => ({ ...res, asked }));
  };

  const rejections = async () => {
    const store = await openInstance(h.home);
    try {
      return await store.all<{ approval_id: string; rejected_reason: string; operation: string }>(
        "select approval_id, rejected_reason, operation from system_audit where kind = 'approval_rejected' order by rowid",
      );
    } finally {
      await store.close();
    }
  };
  const status = async (id: string) => {
    const store = await openInstance(h.home);
    try {
      return (await store.get<{ status: string }>('select status from approvals where id = ?', [id]))?.status;
    } finally {
      await store.close();
    }
  };

  return { h, approvals, api, mcpCall, propose, approve, rejections, status, deps };
}

describe('S13.16 desk rules: propose on every surface, approve with the terminal code', () => {
  it('shows revision 0 with no rules before anything is approved, on every surface', async () => {
    const d = await desk();
    const cli = JSON.parse((await d.h.run(['desk', 'rules', 'show', '--json'])).out);
    const api = (await d.api('desk.rules.show', {})).body.data;
    const mcp = (await d.mcpCall('desk.rules.show', {})).data;
    for (const shown of [cli, api, mcp]) {
      expect(shown).toEqual({ revision: 0, rules: [], default: null, approved_at: null, pending: [] });
    }
  });

  it.each(['cli', 'api', 'mcp'] as const)(
    'a proposal over %s is only pending until the code is typed back',
    async (surface) => {
      const d = await desk();
      const id = await d.propose(surface);
      expect((await readDeskRules(d.h.home)).revision).toBe(0);
      const shown = (await d.api('desk.rules.show', {})).body.data;
      expect(shown.revision).toBe(0);
      expect(shown.pending).toEqual([
        {
          id,
          summary: 'Replace desk rules revision 0 with 2 rules and the default front.',
          expires_at: expect.any(String),
        },
      ]);

      // A wrong code changes nothing, is audited, and leaves the approval open.
      const wrong = await d.approve(id, 'AAA-AAA');
      expect(wrong.asked[0]).toMatch(/Approval code: [A-Z0-9]{3}-[A-Z0-9]{3}\. Type it back/);
      expect(wrong.code).not.toBe(0);
      expect(wrong.err).toContain('That is not the code shown');
      expect((await readDeskRules(d.h.home)).revision).toBe(0);
      expect(await d.status(id)).toBe('pending');
      expect(await d.rejections()).toEqual([
        { approval_id: id, rejected_reason: 'wrong_code', operation: 'desk.rules.set' },
      ]);

      // The word that approves other operations is not the code.
      expect((await d.approve(id, 'approve')).code).not.toBe(0);
      expect((await readDeskRules(d.h.home)).revision).toBe(0);

      const right = await d.approve(id);
      expect(right.err).toBe('');
      expect(right.code).toBe(0);
      const active = await readDeskRules(d.h.home);
      expect(active).toMatchObject({ revision: 1, default: 'front', rules: PROPOSAL.rules });
      const after = (await d.mcpCall('desk.rules.show', {})).data;
      expect(after).toMatchObject({ revision: 1, default: 'front', pending: [], approved_at: expect.any(String) });
    },
  );

  it('a port call without the typed code is rejected as a wrong code', async () => {
    const d = await desk();
    const id = await d.propose('api');
    const res = await d.approvals.approve(id, 'operator-example');
    expect(res).toMatchObject({ ok: false, reason: 'rejected' });
    expect((await readDeskRules(d.h.home)).revision).toBe(0);
    expect((await d.rejections()).map((r) => r.rejected_reason)).toEqual(['wrong_code']);
  });

  it('approving twice, or after a refusal, is a replay and changes nothing', async () => {
    const d = await desk();
    const first = await d.propose('mcp');
    expect((await d.approve(first)).code).toBe(0);
    expect((await d.approvals.approve(first, 'operator-example', { codeConfirmed: true })).ok).toBe(false);
    expect((await readDeskRules(d.h.home)).revision).toBe(1);

    const second = await d.propose('api', 1);
    expect((await d.approvals.refuse(second, 'operator-example')).ok).toBe(true);
    expect((await d.approvals.approve(second, 'operator-example', { codeConfirmed: true })).ok).toBe(false);
    expect((await readDeskRules(d.h.home)).revision).toBe(1);
    expect(await d.rejections()).toEqual([
      { approval_id: first, rejected_reason: 'replayed', operation: 'desk.rules.set' },
      { approval_id: second, rejected_reason: 'replayed', operation: 'desk.rules.set' },
    ]);
  });

  it('a proposal made against a revision that is no longer active is rejected as stale and closed', async () => {
    const d = await desk();
    const a = await d.propose('cli');
    const b = await d.propose('api', 0, { ...PROPOSAL, default: 'studio' });
    expect((await d.approve(a)).code).toBe(0);
    const late = await d.approve(b);
    expect(late.code).not.toBe(0);
    expect(late.err).toMatch(/revision/i);
    expect(await readDeskRules(d.h.home)).toMatchObject({ revision: 1, default: 'front' });
    expect(await d.status(b)).toBe('refused');
    expect(await d.rejections()).toEqual([{ approval_id: b, rejected_reason: 'stale', operation: 'desk.rules.set' }]);
    // Closed: it cannot be tried again.
    expect((await d.approvals.approve(b, 'operator-example', { codeConfirmed: true })).ok).toBe(false);
  });

  it('a missing default or a foreign destination is refused at propose on the CLI', async () => {
    const d = await desk();
    for (const proposal of [
      { ...PROPOSAL, default: 'elsewhere' },
      { ...PROPOSAL, rules: [{ id: 'away', when: {}, to: 'elsewhere', category: 'other' }] },
    ]) {
      const file = join(d.h.home, 'bad.json');
      writeFileSync(file, JSON.stringify(proposal));
      const res = await d.h.run(['desk', 'rules', 'set', '--base-revision', '0', '--file', file]);
      expect(res.code).not.toBe(0);
      expect(res.err).toContain('not a receptionist of this install');
    }
    expect(await d.approvals.list()).toEqual([]);
  });

  it('a destination removed after proposing is rejected at approval as invalid', async () => {
    const d = await desk();
    const id = await d.propose('api');
    const store = await openInstance(d.h.home);
    try {
      await store.run("update receptionists set state = 'removing' where slug = 'studio'");
    } finally {
      await store.close();
    }
    const res = await d.approve(id);
    expect(res.code).not.toBe(0);
    expect(res.err).toContain('not a receptionist of this install');
    expect((await readDeskRules(d.h.home)).revision).toBe(0);
    expect(await d.status(id)).toBe('refused');
    expect(await d.rejections()).toEqual([
      { approval_id: id, rejected_reason: 'invalid', operation: 'desk.rules.set' },
    ]);
  });

  it('an expired proposal does not apply', async () => {
    const d = await desk();
    const id = await d.propose('api');
    const later = createTerminalApprovals({
      home: d.h.home,
      ops: operations,
      services: d.deps.services,
      now: () => Date.now() + 365 * 24 * 3_600_000,
    });
    expect(await later.approve(id, 'operator-example', { codeConfirmed: true })).toMatchObject({
      ok: false,
      reason: 'expired',
    });
    expect((await readDeskRules(d.h.home)).revision).toBe(0);
  });

  it('a pending proposal and the active revision survive a restart', async () => {
    const d = await desk();
    expect((await d.approve(await d.propose('cli'))).code).toBe(0);
    const id = await d.propose('mcp', 1, { ...PROPOSAL, default: 'studio' });
    // A fresh port and store, as a new process would open them.
    const fresh = createTerminalApprovals({ home: d.h.home, ops: operations, services: d.deps.services });
    expect((await fresh.list()).map((p) => p.id)).toEqual([id]);
    expect(await readDeskRules(d.h.home)).toMatchObject({ revision: 1, default: 'front' });
    expect((await d.approve(id)).code).toBe(0);
    expect(await readDeskRules(d.h.home)).toMatchObject({ revision: 2, default: 'studio' });
  });

  it('a token limited to some receptionists is refused on show and set over the API and MCP', async () => {
    const d = await desk();
    const { token } = createTokenRecord(d.h.home, {
      name: 'studio-admin',
      scopes: ['read', 'admin'],
      receptionists: ['studio'],
    });
    for (const name of ['desk.rules.show', 'desk.rules.set']) {
      const res = await d.api(
        name,
        name === 'desk.rules.set' ? { base_revision: 0, proposal: PROPOSAL } : {},
        token.reveal(),
      );
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
    }
    const limited = createMcpServer(operations, d.deps, {
      scope: 'full',
      token: { id: 'tok_limited', scopes: ['read', 'admin'], receptionists: ['studio'] },
    });
    onCleanup(() => limited.close());
    for (const [name, args] of [
      ['desk.rules.show', {}],
      ['desk.rules.set', { base_revision: 0, proposal: PROPOSAL }],
    ] as const) {
      const result = await limited.callTool(name, args);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('forbidden');
    }
    expect(await d.approvals.list()).toEqual([]);
  });
});
