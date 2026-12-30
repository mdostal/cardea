import { expect, it, vi } from 'vitest';
import { gmailChannel } from '../../../../src/adapters/channel/gmail/channel.js';
import { ImapSettings, imapDescriptor } from '../../../../src/adapters/channel/imap/descriptor.js';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import type { KeptMail } from '../../../../src/contracts/outgoing.js';
import { heldReplySentFrom } from '../../../../src/replies/service.js';
import { memoryThreadOwners } from '../../../../src/threads/owners.js';
import { config, fakeImap } from '../../../support/fake-imap.js';
import { mailboxStub } from '../../../support/mailbox.js';
import { openGate } from '../../../support/permits.js';

it('keeps credentials out of settings and enforces the polling bounds', () => {
  expect(imapDescriptor.wizardSteps?.[0]?.fields[0]).toMatchObject({ kind: 'secret', name: 'IMAP_PASSWORD' });
  for (const patch of [{ password: 'fake' }, { poll_seconds: 59 }, { poll_seconds: 181 }, { drafts: 'inbox' }])
    expect(ImapSettings.safeParse({ ...config, ...patch }).success).toBe(false);
  const s = ImapSettings.parse({ ...config, auth_server: undefined });
  expect(ImapSettings.parse(s).auth_server).toBe('');
});

it('resumes by UID across reconnects, separates accounts and notes UIDVALIDITY changes', async () => {
  const gap = vi.fn();
  const { post, client, channel, storage, ctx, api, searches } = fakeImap({ gap });
  const events: InboundEvent[] = [];
  const sink = async (e: InboundEvent) => {
    events.push(e);
  };
  post('First');
  await channel.poll(sink);
  client.close();
  post('Second');
  const restarted = gmailChannel(api, storage, config, ctx);
  await restarted.poll(sink);
  await restarted.poll(sink);
  expect(events).toHaveLength(2);
  expect(searches).toMatchObject([{ uid: '1:1', since: expect.any(Date) }, { uid: '2:2' }]);
  await gmailChannel(api, storage, config, { ...ctx, account: 'second' }).poll(sink);
  expect(events).toHaveLength(4);
  client.epoch++;
  await restarted.poll(sink);
  expect(gap).toHaveBeenCalledWith(expect.objectContaining({ from: '7:3', to: '8:3' }));
  expect(events).toHaveLength(4);
});

it('wakes IDLE on EXISTS, falls back to a bounded timer and closes on abort', async () => {
  const { api, client } = fakeImap();
  await api.profile();
  const stop = new AbortController();
  vi.useFakeTimers();
  try {
    const poll = api.wait?.(stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(config.poll_seconds * 1000);
    await poll;
    expect(client.idles).toBe(0);
    client.capabilities.set('IDLE', true);
    const idle = api.wait?.(stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.idles).toBe(1);
    client.emit('exists');
    await idle;
    expect(vi.getTimerCount()).toBe(0);
    const last = api.wait?.(stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await last;
    expect(client.usable).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('observes with trusted metadata, strips attachments and respects operator ownership on replies', async () => {
  const threads = memoryThreadOwners();
  let observe = true;
  const { post, channel, appended } = fakeImap({ threads, autonomy: () => (observe ? 'observe_only' : 'draft_only') });
  post('Hello', 'Authentication-Results: mx.example.org; dmarc=pass header.from=example.org\r\n', undefined, true);
  let thread = '';
  await channel.poll(async (e) => {
    if (e.type !== 'message') throw Error();
    thread = e.thread.id;
    expect(channel.observing(e.messageRef)).toBe('observe_only');
    expect(e.text).toBe('Hello');
    expect(e.mail).toMatchObject({ subject: 'Question', auth: { dmarc: 'pass', domain: 'example.org' } });
  });
  await threads.detect(thread, 'operator');
  observe = false;
  post('More', 'References: <m1@example.org>\r\n');
  const sink = vi.fn(async (e: InboundEvent) => {
    if (e.type !== 'message') throw Error();
    expect(e.thread.id).toBe(thread);
    expect(channel.observing(e.messageRef)).toBe('operator');
  });
  await channel.poll(sink);
  expect(sink).toHaveBeenCalledOnce();
  expect(appended).toHaveLength(0);
});

it('holds a signed draft by APPEND even at approval autonomy and reconciles operator sending', async () => {
  const finish = vi.fn(async () => {});
  const { channel, post, appended, client } = fakeImap({
    autonomy: () => 'approve_before_send',
    mailbox: mailboxStub({
      async hold() {
        return 'held';
      },
      finish,
    }),
  });
  post('Can we meet?');
  await channel.poll(async (e) => {
    if (e.type === 'message')
      await channel.hold({
        thread: e.thread,
        inReplyTo: e.messageRef,
        sessionId: 'session',
        contactId: 'guest',
        text: 'Yes',
      });
  });
  expect(appended).toHaveLength(1);
  expect(appended[0]).toMatchObject({ folder: 'Drafts', flags: ['\\Draft'] });
  expect(appended[0]?.raw).toContain('In-Reply-To: <m1@example.org>');
  expect(Buffer.from(appended[0]?.raw.split('\r\n\r\n')[1] ?? '', 'base64').toString()).toContain(
    'AI assistant to Alex',
  );
  expect(heldReplySentFrom('channel.imap:work')).toBe('in_imap');
  await expect(channel.sendHeld('held')).rejects.toThrow('mail client');
  client.sent.push('In-Reply-To: <m1@example.org>');
  await channel.poll(async () => {});
  expect(finish).toHaveBeenCalledWith('held', true, undefined, undefined, expect.any(String));
});

it('refuses outbound dispatch before opening the mailbox', async () => {
  const { channel, client, appended } = fakeImap();
  client.close();
  await expect(
    channel.compose({ to: 'desk@example.org', subject: 'Hello', text: 'Hi', sessionId: 's', contactId: 'c' }),
  ).rejects.toThrow('only drafts replies');
  expect(client.usable).toBe(false);
  expect(appended).toHaveLength(0);
});

it('takes back a draft that a later message of ours makes wrong, and writes it again after a yes (s46-approve)', async () => {
  let kept: KeptMail | undefined;
  let why: string | undefined;
  const told: string[] = [];
  const placed = vi.fn(async () => {});
  const {
    channel,
    post,
    appended,
    kept: drafts,
  } = fakeImap(
    {
      autonomy: () => 'draft_only',
      gate: { ...openGate, onTop: async () => why },
      tell: (text) => void told.push(text),
      mailbox: mailboxStub({
        placed,
        async keep(_id, mail) {
          kept = mail;
          return true;
        },
        kept: async () => kept && { mail: kept, text: 'Yes', thread: 't', session: 'session', contactId: 'guest' },
      }),
    },
    true,
  );
  post('Can we meet?');
  await channel.poll(async (e) => {
    if (e.type === 'message')
      await channel.hold({
        thread: e.thread,
        inReplyTo: e.messageRef,
        sessionId: 'session',
        contactId: 'guest',
        text: 'Yes',
      });
  });
  await channel.poll(async () => {});
  expect([drafts.size, told]).toEqual([1, []]);
  why = 'our message out-1 on channel.slack of Monday 2 March has no answer yet';
  await channel.poll(async () => {});
  expect(drafts.size).toBe(0);
  expect(told).toEqual([expect.stringContaining('taken out of your mailbox: our message out-1')]);
  expect(kept).toMatchObject({ to: 'guest@example.org', parent: '<m1@example.org>' });
  why = undefined;
  await channel.writeHeld('held');
  expect(appended).toHaveLength(2);
  expect(appended[1]).toMatchObject({
    folder: 'Drafts',
    raw: expect.stringContaining('In-Reply-To: <m1@example.org>'),
  });
  expect(placed).toHaveBeenCalledWith('held', 't', expect.stringContaining('send it there by hand'), undefined);
});
