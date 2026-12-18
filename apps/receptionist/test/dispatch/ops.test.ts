// PANT-2939 (S13.10, D27, D38, D41, D86-D88): dispatch and outcomes on the CLI, the operator API and MCP.
// A list handed over the API or MCP is a pending approval until a person approves it at the terminal;
// approving holds one draft per person on the outbound receptionist's own connection and sends nothing;
// a reply is an outcome with its thread, and the signed webhook gets it. Pipeline text comes back only
// under `untrusted`. Everything runs on fakes: no network, no mail, no webhook receiver.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { noteInbound } from '../../src/dispatch/service.js';
import { verifyWebhook } from '../../src/dispatch/webhook.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operationOf } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { DISPATCH_OPERATIONS } from '../../src/operations/ops/dispatch.js';
import type { OperationServices } from '../../src/operations/types.js';
import { listHeldReplies } from '../../src/replies/store.js';
import { listThreadOwners } from '../../src/threads/owners.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';
import { fakeComposer, fakeWebhook, SLUG, sampleList, storeConnections, withStore } from './support.js';

let h: FakeInstall;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
  await withStore(h.home, (store) => storeConnections(store, [{ autonomy: 'approve_before_send' }]));
});
afterEach(async () => {
  await h.close();
  // No mail, no webhook receiver and no pipeline was reached.
  expect(h.outbound).toEqual([]);
});

const NAMES = DISPATCH_OPERATIONS.map((op) => op.name);

function rig() {
  const mail = fakeComposer(h.home);
  const hook = fakeWebhook();
  const clock = { at: new Date('2026-12-18T10:00:00.000Z') };
  const services = {
    ...h.services,
    dispatch: { mail: mail.composer, fetch: hook.fetch, now: () => clock.at },
  } as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services, approvals }),
  });
  const mcp = createMcpServer(operations, { home: h.home, services, approvals }, { scope: 'full' });
  const api = async (operation: string, payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${operation}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() as { data: any; untrusted: Record<string, any> } };
  };
  return { ...mail, ...hook, clock, services, approvals, app, mcp, api };
}

describe('the dispatch operations', () => {
  it('are on every surface with nothing excluded; the list and the webhook address wait for a person', () => {
    for (const name of NAMES) expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    expect(operations.get('dispatch.submit')).toMatchObject({
      class: 'approval_required',
      confirm: { scriptable: false },
    });
    expect(operations.get('dispatch.webhook.set')).toMatchObject({ class: 'approval_required', scopes: ['admin'] });
    for (const name of ['dispatch.list', 'dispatch.show', 'outcomes.list']) {
      expect(operations.get(name)).toMatchObject({ mutates: false, scopes: ['read_sensitive'] });
    }
    const program = createProgram({
      registry: operations,
      services: {} as never,
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const wrapped: string[] = [];
    const walk = (cmd: (typeof program.commands)[number]) => {
      const op = operationOf(cmd);
      if (op !== undefined) wrapped.push(op);
      for (const sub of cmd.commands) walk(sub);
    };
    for (const cmd of program.commands.filter((c) => ['dispatch', 'outcomes'].includes(c.name()))) walk(cmd);
    expect(wrapped.sort()).toEqual([...NAMES].sort());
    expect(EXCLUSIONS.filter((e) => /^(dispatch|outcomes)\./.test(e.name))).toEqual([]);
    // The only command that is not an operation shows a secret once.
    expect(COMMAND_EXCLUSIONS.filter((e) => e.command.startsWith('dispatch'))).toEqual([
      expect.objectContaining({ command: 'dispatch webhook secret' }),
    ]);
  });

  it('a list of three over the API is pending; after terminal approval three drafts are held and three dispatched outcomes are listed', async () => {
    const r = rig();
    try {
      const pending = await r.api('dispatch.submit', { slug: SLUG, list: sampleList() });
      expect(pending.status).toBe(202);
      expect(pending.body.data.pending_approval.summary).toContain('3 people');
      // Pending: nothing stored, nothing drafted, nothing sent.
      expect((await r.api('dispatch.list', { slug: SLUG })).body.data.dispatches).toEqual([]);
      expect(r.composed).toEqual([]);

      // MCP asks for the same thing and only creates the same pending approval.
      const viaMcp = await r.mcp.callTool('dispatch.submit', { slug: SLUG, list: sampleList() });
      expect(viaMcp.content[0]?.text).toContain('pending_approval');
      expect(r.composed).toEqual([]);

      const [approval] = await r.approvals.list();
      if (approval === undefined) throw new Error('Expected a pending approval');
      expect(approval.operation).toBe('dispatch.submit');
      const done = await r.approvals.approve(approval.id, 'operator');
      expect(done.ok).toBe(true);

      // Three drafts on the outbound receptionist's own connection, held, to the three addresses.
      expect(r.composed.map((m) => [m.connection, m.to, m.subject])).toEqual([
        ['channel.gmail', 'quinn@northbridge-partners.example', 'Following up on our proposal'],
        ['channel.gmail', 'ari@hireventure.example', 'Following up on our proposal'],
        ['channel.gmail', 'sam@lindenworks.example', 'Following up on our proposal'],
      ]);
      expect(r.composed[0]?.text).toBe(
        'Hello Quinn Harper, I am following up on the proposal we sent. Is there a good time to talk this week?',
      );
      const held = await withStore(h.home, (store) => listHeldReplies(store));
      expect(held.map((x) => x.state)).toEqual(['held', 'held', 'held']);
      // Each thread is Cardea's, set by the dispatch.
      const owners = await withStore(h.home, (store) => listThreadOwners(store));
      expect(owners.map((o) => [o.owner, o.set_by]).sort()).toEqual([
        ['cardea', 'dispatch'],
        ['cardea', 'dispatch'],
        ['cardea', 'dispatch'],
      ]);

      const outcomes = await r.api('outcomes.list', { slug: SLUG });
      expect(outcomes.status).toBe(200);
      expect(
        outcomes.body.data.outcomes.map((o: { kind: string; person_ref: string }) => [o.kind, o.person_ref]),
      ).toEqual([
        ['dispatched', 'p1'],
        ['dispatched', 'p2'],
        ['dispatched', 'p3'],
      ]);
      // `detail` says what the draft was made under; the thread opens the inbox.
      expect(outcomes.body.data.outcomes[0]).toMatchObject({
        detail: 'approve_before_send',
        channel: 'email',
        source: 'pipeline',
      });
      expect(outcomes.body.data.cursor).toBe(3);

      const list = await r.api('dispatch.list', { slug: SLUG });
      expect(list.body.data.dispatches).toHaveLength(1);
      expect(list.body.data.dispatches[0]).toMatchObject({
        source: 'pipeline',
        state: 'open',
        people: 3,
        counts: { drafted: 3, queued: 0 },
        submitted_via: 'cli',
      });
      const id = list.body.data.dispatches[0].id as string;
      const shown = await r.api('dispatch.show', { slug: SLUG, id });
      expect(shown.body.data.people.map((p: { state: string; send: string }) => [p.state, p.send])).toEqual([
        ['drafted', 'on_approval'],
        ['drafted', 'on_approval'],
        ['drafted', 'on_approval'],
      ]);
    } finally {
      await r.mcp.close();
      await r.app.close();
    }
  });

  it('a reply is a replied outcome with its thread, and the signed webhook gets it', async () => {
    const r = rig();
    try {
      // A person sets the webhook; the secret is shown once at the terminal and never over a surface.
      const asked = await r.api('dispatch.webhook.set', { slug: SLUG, url: 'https://hooks.pipeline.example/cardea' });
      expect(asked.status).toBe(202);
      const [hookApproval] = await r.approvals.list();
      if (hookApproval === undefined) throw new Error('Expected a pending approval');
      expect((await r.approvals.approve(hookApproval.id, 'operator')).ok).toBe(true);
      const shown = await r.api('dispatch.webhook.show', { slug: SLUG });
      expect(shown.body.data).toMatchObject({
        configured: true,
        signing: 'unshown',
        url: 'https://hooks.pipeline.example/cardea',
      });
      expect(JSON.stringify(shown.body)).not.toMatch(/[0-9a-f]{64}/);
      const secretRun = await h.run(['dispatch', 'webhook', 'secret', SLUG], { isTerminal: true });
      expect(secretRun.err).toBe('');
      const secret = /\n\s+([0-9a-f]{64})\n/.exec(secretRun.out)?.[1];
      expect(secret).toBeDefined();
      // Shown once.
      expect((await h.run(['dispatch', 'webhook', 'secret', SLUG], { isTerminal: true })).err).toContain(
        'shown already',
      );
      expect((await h.run(['dispatch', 'webhook', 'secret', SLUG], { isTerminal: false })).err).toContain(
        'not a terminal',
      );
      expect((await r.api('dispatch.webhook.show', { slug: SLUG })).body.data.signing).toBe('shown');

      await r.api('dispatch.submit', { slug: SLUG, list: sampleList() });
      const [approval] = await r.approvals.list();
      if (approval === undefined) throw new Error('Expected a pending approval');
      await r.approvals.approve(approval.id, 'operator');
      // The three dispatched outcomes went out when the approved list was worked.
      expect(r.calls.map((c) => JSON.parse(c.body).kind)).toEqual(['dispatched', 'dispatched', 'dispatched']);
      const thread = r.composed[1] ? await threadOf(r.composed[1].replyId) : '';

      // The second person replies in the thread the dispatch started.
      await withStore(h.home, (store) =>
        noteInbound(store, { connection: 'channel.gmail', thread, ref: 'msg-9' }, r.clock.at),
      );
      const outcomes = await r.api('outcomes.list', { slug: SLUG, kind: 'replied' });
      expect(outcomes.body.data.outcomes).toHaveLength(1);
      expect(outcomes.body.data.outcomes[0]).toMatchObject({ kind: 'replied', person_ref: 'p2' });
      // The thread comes back under `untrusted`, the connection beside it.
      expect(outcomes.body.data.outcomes[0].thread.connection).toBe('channel.gmail');
      expect(JSON.stringify(outcomes.body.untrusted)).toContain(thread);
      expect(JSON.stringify(outcomes.body.data)).not.toContain(thread);

      const worked = await r.api('dispatch.work', { slug: SLUG });
      expect(worked.body.data).toMatchObject({ webhook_delivered: 1, webhook_failed: 0 });
      expect(r.calls).toHaveLength(4);
      const replied = r.calls.map((c) => ({ ...c, json: JSON.parse(c.body) })).find((c) => c.json.kind === 'replied');
      expect(replied?.json).toMatchObject({
        kind: 'replied',
        person_ref: 'p2',
        source: 'pipeline',
        list_ref: 'list-1',
        receptionist: SLUG,
        thread: { connection: 'channel.gmail', id: thread },
      });
      // Signed with the secret, over the timestamp and the body.
      expect(
        verifyWebhook(secret ?? '', {
          signature: replied?.headers['x-cardea-signature'] ?? '',
          timestamp: replied?.headers['x-cardea-timestamp'] ?? '',
          body: replied?.body ?? '',
          now: r.clock.at,
        }),
      ).toBe(true);
      expect(
        verifyWebhook('a-different-secret', {
          signature: replied?.headers['x-cardea-signature'] ?? '',
          timestamp: replied?.headers['x-cardea-timestamp'] ?? '',
          body: replied?.body ?? '',
          now: r.clock.at,
        }),
      ).toBe(false);
      // Delivered once: another run sends nothing more.
      expect((await r.api('dispatch.work', { slug: SLUG })).body.data.webhook_delivered).toBe(0);
    } finally {
      await r.mcp.close();
      await r.app.close();
    }

    async function threadOf(replyId: string): Promise<string> {
      const held = await withStore(h.home, (store) => listHeldReplies(store));
      return held.find((x) => x.id === replyId)?.threadId ?? '';
    }
  });

  it('with no pipeline configured nothing else changes, and the operations answer on the operator surfaces only', async () => {
    const r = rig();
    try {
      // No dispatch, no webhook: the other operations work as before and dispatch reads are empty.
      expect((await r.api('dispatch.list', { slug: SLUG })).body.data.dispatches).toEqual([]);
      expect((await r.api('outcomes.list', { slug: SLUG })).body.data).toEqual({ outcomes: [], cursor: 0 });
      expect((await r.api('dispatch.webhook.show', { slug: SLUG })).body.data).toMatchObject({
        configured: false,
        signing: 'none',
      });
      expect((await r.api('replies.list', { slug: SLUG })).status).toBe(200);
      expect((await r.api('threads.owner.show', { slug: SLUG })).status).toBe(200);
      // `dispatch.work` with nothing to do is a no-op.
      expect((await r.api('dispatch.work', { slug: SLUG })).body.data).toMatchObject({
        drafted: 0,
        webhook_delivered: 0,
      });
    } finally {
      await r.mcp.close();
      await r.app.close();
    }
  });
});
