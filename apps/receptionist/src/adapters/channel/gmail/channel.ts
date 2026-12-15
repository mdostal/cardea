import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ScopeStorage } from '@cardea/conversation';
import type { ChannelContext } from '../../../channels/kind.js';
import type { HeldReplyDraft } from '../../../channels/text/runner.js';
import type { InboundSink, MessageChannelParts } from '../../../contracts/index.js';
import type { GmailApi } from './api.js';
import { candidate, header } from './mail.js';
import { type MailSettings, signed } from './settings.js';

interface Waiting {
  draft: string;
  thread: string;
  session: string;
  held: string;
  parent: string;
}
export interface MailboxContext {
  stayOut: NonNullable<ChannelContext['stayOut']>;
  audience: ChannelContext['audience'];
  mailbox: NonNullable<ChannelContext['mailbox']>;
  resume(session: string): void;
  settled(): Promise<void>;
  onError(error: Error): void;
  wait?(signal: AbortSignal): Promise<void>;
}
export function gmailChannel(api: GmailApi, storage: ScopeStorage, s: MailSettings, ctx: MailboxContext) {
  const stop = new AbortController();
  let address = '';
  let prefix = '';
  let waiting: Waiting[] = [];
  const save = () => storage.set(prefix + 'waiting', JSON.stringify(waiting));
  async function reconcile() {
    for (const item of [...waiting]) {
      if (await api.exists(item.draft)) continue;
      const messages = await api.thread(item.thread);
      const sent = messages.some(
        (m) => m.labelIds.includes('SENT') && header(m.payload, 'in-reply-to') === item.parent,
      );
      await ctx.mailbox.finish(item.held, sent);
      waiting = waiting.filter((w) => w !== item);
      await save();
      ctx.resume(item.session);
    }
  }
  async function current(thread: string) {
    if (stop.signal.aborted || ctx.audience() !== 'guests' || waiting.some((w) => w.thread === thread)) return;
    const mail = candidate(await api.thread(thread), address, s);
    if (!mail || mail.thread !== thread || stop.signal.aborted || ctx.audience() !== 'guests') return;
    if (await ctx.stayOut(mail.sender, thread)) return;
    if (!stop.signal.aborted && ctx.audience() === 'guests') return mail;
  }
  async function write(thread: string, text: string, ref?: string) {
    // The operator may have replied or started drafting during the model turn.
    const mail = await current(thread);
    if (!mail || (ref && mail.ref !== ref)) return;
    const draft = await api.create(mail, address, text);
    return { draft, mail };
  }
  // The runner swallows delivery errors. Persist one turn before doing network I/O,
  // then flush it from the serial poll loop before advancing the mailbox cursor.
  async function hold(input: HeldReplyDraft) {
    await storage.set(prefix + 'pending', JSON.stringify({ ...input, text: signed(input.text, s) }));
  }
  async function flush() {
    const key = prefix + 'pending';
    const raw = await storage.get(key);
    if (!raw) return;
    const input = JSON.parse(raw) as HeldReplyDraft & { created?: { draft: string; parent: string } };
    const thread = input.thread.id;
    if (!input.created) {
      const result = await write(thread, input.text, input.inReplyTo);
      if (!result) {
        await storage.delete(key);
        ctx.resume(input.sessionId);
        return;
      }
      input.created = { draft: result.draft, parent: result.mail.parent };
      await storage.set(key, JSON.stringify(input));
    }
    if (!waiting.some((w) => w.draft === input.created?.draft)) {
      const held = await ctx.mailbox.hold(input);
      waiting.push({ held, session: input.sessionId, thread, ...input.created });
      await save();
    }
    await storage.set(prefix + 'seen/' + input.inReplyTo, '1');
    await storage.delete(key);
  }
  async function poll(sink: InboundSink) {
    if (ctx.audience() !== 'guests' && !prefix) return;
    const profile = await api.profile();
    address = profile.emailAddress;
    prefix = createHash('sha256').update(address).digest('hex') + '/';
    waiting = JSON.parse((await storage.get(prefix + 'waiting')) ?? '[]') as Waiting[];
    const key = prefix + 'cursor';
    const cursor = await storage.get(key);
    // Snapshot before listing so changes during a rescan arrive in the next poll.
    const changes = (cursor ? await api.changes(cursor) : undefined) ?? (await api.changes(undefined));
    if (!changes) throw new Error('Gmail history unavailable');
    if (ctx.audience() === 'guests') await flush();
    await reconcile();
    if (ctx.audience() !== 'guests') return;
    for (const thread of new Set(changes.refs.values())) {
      if (stop.signal.aborted || ctx.audience() !== 'guests') return;
      const mail = await current(thread);
      if (!mail || !changes.refs.has(mail.ref)) continue;
      const seen = prefix + 'seen/' + mail.ref;
      if (await storage.get(seen)) continue;
      await sink({
        type: 'message',
        thread: { id: thread },
        messageRef: mail.ref,
        author: { id: mail.sender },
        direct: true,
        attachments: 0,
        text: mail.text,
      });
      await ctx.settled();
      await flush();
      await storage.set(seen, '1');
    }
    await storage.set(key, changes.checkpoint ?? profile.historyId);
  }
  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads'] },
    identity: { kind: 'email', assurance: 'claimed', selfPairing: false },
    limits: { maxTextLength: 32000 },
    async listen(sink, signal) {
      const running = AbortSignal.any([signal, stop.signal]);
      while (!running.aborted) {
        try {
          await poll(sink);
        } catch {
          if (!running.aborted) ctx.onError(new Error('Gmail synchronization failed'));
        }
        if (running.aborted) return;
        await (ctx.wait?.(running) ?? delay(30000, undefined, { signal: running })).catch(() => {});
      }
    },
    async deliver(thread, text, ref) {
      if (!address) address = (await api.profile()).emailAddress;
      const result = await write(thread.id, text, ref);
      if (!result) throw new Error('Gmail thread unavailable');
      return { messageRef: result.draft };
    },
    async dispose() {
      stop.abort();
    },
  };
  return { parts, hold, poll };
}
