// S6.10 - S6.13: Held replies (s6-replies-that-wait, D61).
// - S6.10: Given `replies.hold` on, when the receptionist answers, nothing is sent until approved.
// - S6.11: Given a held reply, when the operator edits and approves it, edited text is sent and both texts are kept.
// - S6.12: Given two approvals at once, when both run, the reply is sent once.
// - S6.13: Given `replies.hold off` over the API or MCP, only a pending approval exists.
import { describe, expect, it } from 'vitest';
import { runTextChannel } from '../../../src/channels/text/index.js';
import { scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import { createApiPlugin } from '../../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../../src/control/mcp/server.js';
import { createOperatorServer } from '../../../src/http/operator.js';
import { operations } from '../../../src/operations/index.js';
import { createRepliesService } from '../../../src/replies/service.js';
import { defaultRepliesHold, effectiveRepliesHold } from '../../../src/settings/schema.js';
import type { Slug } from '../../../src/store/slug.js';
import { bearer, captureLogger, TOKEN } from '../../http/support.js';
import { settingsHome } from '../../settings/helpers.js';
import { fakeTime } from '../../support/takeover-rig.js';

const SLUG = 'studio' as Slug;

function fakeHost(replyText: string) {
  let seq = 0;
  return {
    async begin() {
      const ac = new AbortController();
      const sessionId = `sess-${++seq}`;
      return {
        sessionId,
        signal: ac.signal,
        outcome: () => undefined,
        async finish() {
          return { action: { type: 'end' as const }, reason: 'done' };
        },
        async *handler() {
          yield {
            type: 'reply' as const,
            reply: { parts: [{ type: 'text' as const, text: replyText }] },
          };
        },
      };
    },
  };
}

describe('s6-replies-that-wait (S6.10 - S6.13)', () => {
  it('S6.10: given replies.hold on, nothing is sent until the reply is approved', async () => {
    const { home } = await settingsHome();
    const time = fakeTime();
      const delivered: { threadId: string; text: string }[] = [];
      const notices: string[] = [];

      const replies = createRepliesService({
        deliver: async (_slug, reply, text) => {
          delivered.push({ threadId: reply.threadId, text });
        },
        notify: async (_slug, text) => {
          notices.push(text);
        },
        clock: time.clock,
      });

      const scripted = scriptedTextChannel();
      const channel = runTextChannel(scripted.parts, {
        salt: 'salt-s6-10',
        audience: () => 'guests',
        repliesHold: () => true,
        onHoldReply: async (draft) => {
          await replies.hold(home, SLUG, {
            sessionId: draft.sessionId,
            channelId: 'channel.gmail',
            thread: draft.thread,
            inReplyTo: draft.inReplyTo,
            contactId: draft.contactId,
            draftText: draft.text,
            expireDays: 7,
          });
        },
        clock: time.clock,
        timers: time.timers,
      });

      const stop = new AbortController();
      const running = channel.run(fakeHost('Hello from the receptionist!') as never, stop.signal);

      await scripted.platform.post({
        thread: 'thread-1',
        direct: true,
        from: 'alice@example.com',
        text: 'Hi, is anyone available?',
      });
      await channel.settled();

      // Nothing was sent to the channel yet!
      expect(scripted.platform.delivered).toHaveLength(0);
      expect(delivered).toHaveLength(0);

      // A notice was sent to the operator.
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('waiting for your approval');

      // One held reply is stored.
      const listed = await replies.list(home, SLUG, { state: 'held' });
      expect(listed).toHaveLength(1);
      expect(listed[0]?.draftText).toBe('Hello from the receptionist!');
      expect(listed[0]?.state).toBe('held');

      // Approve it -> now it is sent!
      const approved = await replies.approve(home, SLUG, listed[0]!.id);
      expect(approved.ok).toBe(true);
      if (approved.ok) {
        expect(approved.reply.state).toBe('sent');
        expect(approved.reply.sentText).toBe('Hello from the receptionist!');
      }
      expect(delivered).toEqual([{ threadId: 'thread-1', text: 'Hello from the receptionist!' }]);

      stop.abort();
      await running;
  });

  it('S6.11: editing and approving a held reply sends the edited text and keeps both texts', async () => {
    const { home } = await settingsHome();
    const delivered: string[] = [];
      const replies = createRepliesService({
        deliver: async (_slug, _reply, text) => {
          delivered.push(text);
        },
      });

      const held = await replies.hold(home, SLUG, {
        sessionId: 'sess-edit-1',
        channelId: 'channel.gmail',
        thread: { id: 'thread-2', kind: 'direct' },
        inReplyTo: 'msg-2',
        contactId: 'contact-2',
        draftText: 'Original draft reply.',
        expireDays: 7,
      });
      expect(held.ok).toBe(true);
      if (!held.ok) return;

      const edited = await replies.edit(home, SLUG, held.reply.id, 'Edited reply from operator.');
      expect(edited.ok).toBe(true);
      if (edited.ok) {
        expect(edited.reply.draftText).toBe('Original draft reply.');
        expect(edited.reply.editedText).toBe('Edited reply from operator.');
        expect(edited.reply.state).toBe('held');
      }

      const approved = await replies.approve(home, SLUG, held.reply.id);
      expect(approved.ok).toBe(true);
      if (approved.ok) {
        expect(approved.reply.state).toBe('sent');
        expect(approved.reply.draftText).toBe('Original draft reply.');
        expect(approved.reply.editedText).toBe('Edited reply from operator.');
        expect(approved.reply.sentText).toBe('Edited reply from operator.');
      }
      expect(delivered).toEqual(['Edited reply from operator.']);
  });

  it('S6.12: two concurrent approvals send the reply exactly once', async () => {
    const { home } = await settingsHome();
    let sendCount = 0;
      const replies = createRepliesService({
        deliver: async () => {
          sendCount += 1;
          await new Promise((r) => setTimeout(r, 20));
        },
      });

      const held = await replies.hold(home, SLUG, {
        sessionId: 'sess-race-1',
        channelId: 'channel.linkedin',
        thread: { id: 'thread-3', kind: 'direct' },
        contactId: 'contact-3',
        draftText: 'Thanks for reaching out.',
        expireDays: 7,
      });
      expect(held.ok).toBe(true);
      if (!held.ok) return;

      const [r1, r2] = await Promise.all([
        replies.approve(home, SLUG, held.reply.id),
        replies.approve(home, SLUG, held.reply.id),
      ]);

      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(sendCount).toBe(1);
  });

  it('S6.13: replies.hold off over the API or MCP only creates a pending approval', async () => {
    const h = await settingsHome();
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );

    // First turn replies.hold ON (narrowing, allowed without terminal approval).
    const onRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'replies.hold', value: 'on' },
    });
    expect(onRes.statusCode).toBe(200);

    // Now try to turn replies.hold OFF over API -> must create a pending approval (202).
    const apiOff = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'replies.hold', value: 'off' },
    });
    expect(apiOff.statusCode).toBe(202);
    const apiBody = apiOff.json() as { data: { pending_approval: { id: string } } };
    expect(apiBody.data.pending_approval.id).toBeTruthy();

    // Try to turn replies.hold OFF over MCP -> must also create a pending approval.
    const mcpOff = await mcp.callTool('settings.set', { slug: 'studio', key: 'replies.hold', value: 'off' });
    expect(mcpOff.isError).toBeFalsy();
    const mcpPayload = JSON.parse(mcpOff.content[0]?.text ?? '{}') as {
      data: { pending_approval: { id: string } };
    };
    expect(mcpPayload.data.pending_approval.id).toBe(apiBody.data.pending_approval.id);

    // Setting is still ON in the store!
    const stored = (await h.stored('studio')).document as { replies?: { hold?: boolean } };
    expect(stored.replies?.hold).toBe(true);

    await app.close();
  });

  it('enforces one held reply per conversation, expires after expire_days, and defaults mail/LinkedIn to hold on', async () => {
    expect(defaultRepliesHold('channel.gmail')).toBe(true);
    expect(defaultRepliesHold('channel.linkedin')).toBe(true);
    expect(defaultRepliesHold('channel.slack')).toBe(false);
    expect(defaultRepliesHold('channel.discord')).toBe(false);
    expect(effectiveRepliesHold({ id: 'channel.gmail' })).toBe(true);
    expect(effectiveRepliesHold({ id: 'channel.slack' })).toBe(false);

    const { home } = await settingsHome();
    let nowMs = Date.parse('2026-12-01T12:00:00.000Z');
      const notices: string[] = [];
      const replies = createRepliesService({
        deliver: async () => {},
        notify: async (_slug, text) => {
          notices.push(text);
        },
        clock: { now: () => nowMs },
      });

      const first = await replies.hold(home, SLUG, {
        sessionId: 'sess-one-1',
        channelId: 'channel.gmail',
        thread: { id: 'thread-4', kind: 'direct' },
        contactId: 'contact-4',
        draftText: 'First draft',
        expireDays: 7,
      });
      expect(first.ok).toBe(true);

      // Second held reply on the same conversation is refused.
      const second = await replies.hold(home, SLUG, {
        sessionId: 'sess-one-1',
        channelId: 'channel.gmail',
        thread: { id: 'thread-4', kind: 'direct' },
        contactId: 'contact-4',
        draftText: 'Second draft',
        expireDays: 7,
      });
      expect(second.ok).toBe(false);

      // Advance clock by 8 days -> expired and dropped, operator notified.
      nowMs += 8 * 24 * 60 * 60 * 1000;
      const expired = await replies.expire(home, SLUG);
      expect(expired).toHaveLength(1);
      expect(expired[0]?.state).toBe('dropped');
      expect(expired[0]?.dropReason).toBe('expired');
      expect(notices.some((n) => n.includes('expired'))).toBe(true);
  });
});
