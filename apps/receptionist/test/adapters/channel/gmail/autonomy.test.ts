// PANT-2940 (S13.2b, D88, plan G2 and G15): what a Gmail connection does in each autonomy mode. In
// observe-only nothing is drafted and the session says so. In approve-before-send, approving one held
// reply (CLI, API or the Waiting replies screen) sends exactly that draft with one `drafts.send`, as
// Gmail holds it, only after the leak guard passed it, and `reply.sent` records it; over MCP the approval
// is refused with the terminal command. In draft-only Cardea never sends.
import { describe, expect, it } from 'vitest';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import type { Autonomy } from '../../../../src/channels/autonomy.js';
import type { OutboundDraft } from '../../../../src/channels/kind.js';
import { createApiPlugin } from '../../../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../../../src/control/mcp/server.js';
import { contactStore, setContactLevel } from '../../../../src/handover/store.js';
import { createOperatorServer } from '../../../../src/http/operator.js';
import { contactIdFor } from '../../../../src/knowledge/contact-id.js';
import { operations } from '../../../../src/operations/index.js';
import { storedContactLevels } from '../../../../src/policy/index.js';
import { createRepliesService } from '../../../../src/replies/service.js';
import { readSettings, storedMailConnections } from '../../../../src/settings/service.js';
import type { Store } from '../../../../src/store/sqlite.js';
import { createTriage, mailTriage } from '../../../../src/triage/index.js';
import { bearer, captureLogger, TOKEN } from '../../../http/support.js';
import { settings as gmailSettings, incoming } from '../../../support/fake-gmail.js';
import { ESTABLISHED, FREE_MAIL, fakeClassifier, fakeDomains, RECEIVED } from '../../../triage/fixtures.js';
import { mailRig } from './rig.js';

type Rig = Awaited<ReturnType<typeof mailRig>>;

/** The replies service of the running service, over the rig's own Gmail connection in `mode`. */
function repliesOver(r: Rig, mode: () => Autonomy) {
  return createRepliesService({
    async deliver() {
      throw new Error('Unexpected delivery');
    },
    mailConnections: async () => ({
      channels: [{ id: 'channel.gmail', audience: 'guests', autonomy: mode() }],
      responding: true,
    }),
    sendHeld: (_slug, reply) => r.channel.sendHeld(reply.id),
  });
}

/** A leak guard that lets everything through and keeps what it was asked. */
function passing() {
  const asked: OutboundDraft[] = [];
  return {
    asked,
    async outbound(draft: OutboundDraft) {
      asked.push(draft);
      return true;
    },
  };
}

describe('PANT-2940 Gmail autonomy modes', () => {
  it('given observe-only, when a message arrives, no draft exists and the session shows it observed', async ({
    onTestFinished,
  }) => {
    const r = await mailRig(undefined, {}, undefined, { autonomy: () => 'observe_only' });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);
    expect(r.ofType('session.started')).toHaveLength(1);
    expect(r.ofType('turn.heard')).toHaveLength(1);
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'observe_only' }]);
    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.writes).toEqual([]);
    expect(r.fake.drafts).toEqual([]);
    expect(await r.replies()).toEqual([]);
  });

  it('given approve-before-send and a held draft, an approval sends exactly that draft once and reply.sent records it', async ({
    onTestFinished,
  }) => {
    const guard = passing();
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: guard.outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    expect(held?.state).toBe('held');
    expect(r.fake.sent).toEqual([]);

    const replies = repliesOver(r, () => 'approve_before_send');
    // Two approvals at once: one send.
    const [first, second] = await Promise.all([
      replies.approve(r.home, r.slug, held?.id ?? ''),
      replies.approve(r.home, r.slug, held?.id ?? ''),
    ]);
    expect([first, second].filter((a) => a.ok)).toHaveLength(1);
    expect(r.fake.sent).toEqual(['d1']);
    expect(r.fake.writes.filter((w) => w === 'drafts/send')).toEqual(['drafts/send']);
    const [after] = await r.replies();
    expect(after).toMatchObject({ id: held?.id, state: 'sent' });
    expect(after?.sentText).toBe(held?.draftText);
    // The leak guard read the whole draft, for its one recipient, on the reply's session.
    expect(guard.asked).toEqual([
      {
        sessionId: held?.sessionId,
        text: held?.draftText,
        recipients: [{ kind: 'mail', address: 'guest@example.com' }],
      },
    ]);
    const sent = r.ofType('reply.sent');
    expect(sent.map((e) => ({ data: e.data, sessionId: e.sessionId, channel: e.channel.id }))).toEqual([
      { data: { replyId: held?.id, approval: 'operator' }, sessionId: held?.sessionId, channel: 'channel.gmail' },
    ]);
    // A third approval finds it sent and sends nothing.
    expect((await replies.approve(r.home, r.slug, held?.id ?? '')).ok).toBe(false);
    expect(r.fake.sent).toEqual(['d1']);
  });

  it('sends the draft as the operator edited it in Gmail, and records that text as sent', async ({
    onTestFinished,
  }) => {
    const guard = passing();
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: guard.outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    r.fake.edited = {
      text: 'Thanks, Tuesday works. Talk then.',
      to: 'Guest <guest@example.com>, ops@hireventure.example',
    };
    const approved = await repliesOver(r, () => 'approve_before_send').approve(r.home, r.slug, held?.id ?? '');
    expect(approved).toMatchObject({
      ok: true,
      reply: { state: 'sent', sentText: 'Thanks, Tuesday works. Talk then.' },
    });
    expect(guard.asked[0]?.recipients).toEqual([
      { kind: 'mail', address: 'guest@example.com' },
      { kind: 'mail', address: 'ops@hireventure.example' },
    ]);
  });

  it('refuses approving a Gmail draft with replacement text', async ({ onTestFinished }) => {
    const guard = passing();
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: guard.outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    expect(await repliesOver(r, () => 'approve_before_send').approve(r.home, r.slug, held?.id ?? '', 'Other')).toEqual({
      ok: false,
      reason: 'Edit this draft in Gmail; approving sends it as Gmail holds it.',
    });
    expect(r.fake.sent).toEqual([]);
  });

  it('given draft-only, an approval is refused with the command that lets Cardea send, and nothing is sent', async ({
    onTestFinished,
  }) => {
    const r = await mailRig(undefined, {}, undefined, { autonomy: () => 'draft_only', outbound: passing().outbound });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    const answer = await repliesOver(r, () => 'draft_only').approve(r.home, r.slug, held?.id ?? '');
    expect(answer).toEqual({
      ok: false,
      reason: `Cardea does not send on channel.gmail (draft_only): send or delete this draft in Gmail, or let Cardea send what you approve with cardea settings set ${r.slug} autonomy.channel.gmail approve_before_send.`,
    });
    // Even asked directly, the connection itself refuses.
    await expect(r.channel.sendHeld(held?.id ?? '')).rejects.toThrow('Cardea only drafts here');
    expect(r.fake.sent).toEqual([]);
    expect((await r.replies())[0]?.state).toBe('held');
  });

  it('a draft the leak guard refuses, or with no guard at all, is not sent and stays held', async ({
    onTestFinished,
  }) => {
    let allow = false;
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: async () => allow,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    const replies = repliesOver(r, () => 'approve_before_send');
    expect(await replies.approve(r.home, r.slug, held?.id ?? '')).toEqual({
      ok: false,
      reason: `Could not send reply ${held?.id}: The leak guard refused this draft; edit it in Gmail`,
    });
    expect(r.fake.sent).toEqual([]);
    expect((await r.replies())[0]?.state).toBe('held');
    allow = true;
    expect((await replies.approve(r.home, r.slug, held?.id ?? '')).ok).toBe(true);
    expect(r.fake.sent).toEqual(['d1']);

    const bare = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
    });
    onTestFinished(() => bare.close());
    const [waiting] = await bare.replies();
    await expect(bare.channel.sendHeld(waiting?.id ?? '')).rejects.toThrow('leak guard refused');
    expect(bare.fake.sent).toEqual([]);
  });

  it('a draft deleted in Gmail is not sent', async ({ onTestFinished }) => {
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: passing().outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    r.fake.exists = false;
    const answer = await repliesOver(r, () => 'approve_before_send').approve(r.home, r.slug, held?.id ?? '');
    expect(answer).toEqual({ ok: false, reason: `Could not send reply ${held?.id}: This draft is no longer in Gmail` });
    expect(r.fake.sent).toEqual([]);
  });

  it('a CLI process hands the approval to the running service, and says so when none runs', async ({
    onTestFinished,
  }) => {
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: passing().outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    const service = repliesOver(r, () => 'approve_before_send');
    const asked: string[] = [];
    const cli = (running: boolean) =>
      createRepliesService({
        async deliver() {
          throw new Error('Unexpected delivery');
        },
        mailConnections: async () => ({
          channels: [{ id: 'channel.gmail', audience: 'guests', autonomy: 'approve_before_send' }],
          responding: true,
        }),
        async forward(home, slug, id) {
          asked.push(id);
          if (!running) return undefined;
          const answer = await service.approve(home, slug, id);
          return answer.ok ? { ok: true } : answer;
        },
      });
    expect(await cli(false).approve(r.home, r.slug, held?.id ?? '')).toEqual({
      ok: false,
      reason: 'The receptionist service must be running to send an approved reply.',
    });
    expect(r.fake.sent).toEqual([]);
    expect(await cli(true).approve(r.home, r.slug, held?.id ?? '')).toMatchObject({
      ok: true,
      reply: { id: held?.id, state: 'sent' },
    });
    expect(asked).toEqual([held?.id, held?.id]);
    expect(r.fake.sent).toEqual(['d1']);
  });

  it('approves over the API and sends once; an MCP approve is refused with the terminal command', async ({
    onTestFinished,
  }) => {
    const r = await mailRig(undefined, {}, undefined, {
      connected: true,
      ownSalt: true,
      autonomy: () => 'approve_before_send',
      outbound: passing().outbound,
    });
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    const id = held?.id ?? '';
    const services = { replies: repliesOver(r, () => 'approve_before_send') } as never;
    const approvals = createTerminalApprovals({ home: r.home, ops: operations, services });
    const mcp = createMcpServer(operations, { home: r.home, services, approvals }, { scope: 'full' });
    const refused = await mcp.callTool('replies.approve', { slug: r.slug, id });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain(`cardea replies approve ${r.slug} ${id}`);
    expect(r.fake.sent).toEqual([]);
    expect((await r.replies())[0]?.state).toBe('held');

    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: r.home, services, approvals }),
    });
    onTestFinished(() => app.close());
    await app.ready();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/replies.approve',
      headers: bearer(TOKEN),
      payload: { slug: r.slug, id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { reply: { id, state: 'sent', channel_id: 'channel.gmail' } } });
    expect(r.fake.sent).toEqual(['d1']);
    expect(r.ofType('reply.sent')).toHaveLength(1);
  });

  it('the Inbox offers Approve (sent_from cardea) exactly where approving sends: approve-before-send with responding on, not observe-only', async ({
    onTestFinished,
  }) => {
    // A known client at an invented firm, DMARC passing, so triage puts the thread in the Inbox and drafts.
    const CLIENT = 'quinn@lindenworks.example';
    const client: Message = incoming('Could we find thirty minutes next week? Quinn', 'm1');
    client.internalDate = String(Date.parse(RECEIVED));
    client.payload.headers = [
      {
        name: 'Authentication-Results',
        value:
          'mx.google.com; dkim=pass header.i=@lindenworks.example; spf=pass smtp.mailfrom=lindenworks.example; dmarc=pass (p=REJECT) header.from=lindenworks.example',
      },
      { name: 'From', value: `Quinn Harper <${CLIENT}>` },
      { name: 'Subject', value: 'Catch up next week?' },
      { name: 'Message-ID', value: '<m1@example.com>' },
      { name: 'Date', value: 'Mon, 14 Dec 2026 10:00:00 -0500' },
    ];
    const triage = createTriage({
      domains: fakeDomains(ESTABLISHED),
      llm: fakeClassifier({ subject_role: 'none', body_role: 'none', sender_kind: 'other' }),
      freeMailDomains: [FREE_MAIL],
    });
    let mode: Autonomy = 'approve_before_send';
    const r = await mailRig(
      (f) => {
        f.messages = [client];
      },
      {},
      undefined,
      {
        autonomy: () => mode,
        outbound: passing().outbound,
        triage: (store: Store, connection: string) =>
          mailTriage({ triage, store, connection, contacts: storedContactLevels(store) }),
        ownSalt: true,
        before: async (rig) => {
          await setContactLevel(
            rig.store,
            {
              contact_id: contactIdFor(contactStore(rig.store).salt, 'email', CLIENT),
              person_name: 'Quinn Harper',
              level: 'client',
              reason: 'Retainer client',
            },
            RECEIVED,
          );
        },
      },
    );
    onTestFinished(() => r.close());
    const [held] = await r.replies();
    expect(held?.state).toBe('held');

    /** Stores the receptionist's settings as the operator set them: the connection's mode, responding on. */
    const store = async (autonomy: Autonomy) => {
      const { document } = await readSettings(r.store);
      const next = {
        ...document,
        level: 'responding',
        response_rules: { ...document.response_rules, may_respond: true },
        channels: [{ id: 'channel.gmail', settings: { ...gmailSettings }, audience: 'guests', autonomy }],
      };
      await r.store.run(
        `insert into settings (singleton, document, updated_at) values (1, ?, ?)
         on conflict (singleton) do update set document = excluded.document, updated_at = excluded.updated_at`,
        [JSON.stringify(next), new Date().toISOString()],
      );
    };
    const services = {
      replies: createRepliesService({
        async deliver() {
          throw new Error('Unexpected delivery');
        },
        mailConnections: storedMailConnections,
        sendHeld: (_slug, reply) => r.channel.sendHeld(reply.id),
      }),
    } as never;
    const approvals = createTerminalApprovals({ home: r.home, ops: operations, services });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: r.home, services, approvals }),
    });
    onTestFinished(() => app.close());
    await app.ready();
    const call = (operation: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload });
    const sentFrom = async () => {
      const res = await call('inbound.list', { slug: r.slug });
      expect(res.statusCode).toBe(200);
      const threads = (res.json() as { data: { threads: { reply: { id: string; sent_from: string } | null }[] } }).data
        .threads;
      return threads.map((t) => t.reply && { id: t.reply.id, sent_from: t.reply.sent_from });
    };

    await store('observe_only');
    mode = 'observe_only';
    expect(await sentFrom()).toEqual([{ id: held?.id, sent_from: 'in_gmail' }]);

    await store('approve_before_send');
    mode = 'approve_before_send';
    expect(await sentFrom()).toEqual([{ id: held?.id, sent_from: 'cardea' }]);
    const approved = await call('replies.approve', { slug: r.slug, id: held?.id });
    expect(approved.statusCode).toBe(200);
    expect(r.fake.sent).toEqual(['d1']);
    expect(r.ofType('reply.sent')).toHaveLength(1);
  });
});
