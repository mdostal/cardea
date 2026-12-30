import { randomUUID } from 'node:crypto';
import type { ImapFlow, SearchObject } from 'imapflow';
import PostalMime from 'postal-mime';
import { handOver } from '../../../outgoing/permit.js';
import type { MailApi } from '../gmail/channel.js';
import { draft, header, type Message } from '../gmail/mail.js';
import type { ImapConfig } from './descriptor.js';
import { hash, mailSearch, messageId, rootOf, sentId } from './search.js';

const maxBytes = 2 * 1024 * 1024;
const uid = { uid: true } as const;

// The runner serializes mailbox operations. Never select another folder during a FETCH.
export function imapApi(s: ImapConfig, connect: () => ImapFlow): MailApi {
  let client: ImapFlow;
  let validity: string;
  let next: number;
  const latest = new Map<string, number>();
  const namespace = JSON.stringify(['imap', s.host, s.port, s.label]);
  const close = () => client?.close();
  const beside = mailSearch(s, connect);
  async function select(folder: string) {
    return client.mailboxOpen(folder, { readOnly: true });
  }
  async function search(query: SearchObject) {
    const found = await client.search(query, { ...uid, strict: true });
    if (!found) throw new Error('Mailbox search failed');
    return found;
  }
  async function read(n: number): Promise<Message | undefined> {
    const row = await client.fetchOne(
      n,
      { source: { start: 0, maxLength: maxBytes + 1 }, internalDate: true, flags: true },
      uid,
    );
    if (!row) return;
    if (!row.source || row.source.length > maxBytes || row.flags?.has('\\Deleted')) return;
    const parsed = await PostalMime.parse(row.source, { forceRfc822Attachments: true });
    const headers = parsed.headers.map(({ key, value }) => ({
      name: key,
      value: key === 'subject' ? (parsed.subject ?? value) : value,
    }));
    const payload = {
      headers,
      mimeType: 'text/plain',
      body: { data: Buffer.from(parsed.text ?? '').toString('base64url') },
    };
    const root = rootOf(payload);
    if (!root) return;
    const labels = [s.label];
    if (row.flags?.has('\\Draft')) labels.push('DRAFT');
    if (row.flags?.has('$Junk')) labels.push('SPAM');
    return {
      id: validity + '_' + n,
      threadId: hash(root),
      labelIds: labels,
      payload,
      internalDate: row.internalDate ? String(new Date(row.internalDate).getTime()) : undefined,
    };
  }
  async function related(folder: string, root: string, parent: string) {
    const box = await select(folder);
    const ids = await search({
      deleted: false,
      or: [{ header: { references: root } }, { header: { 'in-reply-to': parent } }, { header: { 'message-id': root } }],
    });
    if (!ids.length) return [];
    const rows = await client.fetchAll(
      ids,
      { headers: ['In-Reply-To', 'Message-ID', 'References'], internalDate: true },
      uid,
    );
    return Promise.all(
      rows.map(async (row) => {
        const mail = await PostalMime.parse(row.headers ?? Buffer.alloc(0));
        const headers = mail.headers.map(({ key, value }) => ({ name: key, value }));
        return {
          id: folder === s.sent ? sentId(s, String(box.uidValidity), row.uid, headers) : String(row.uid),
          threadId: hash(root),
          labelIds: [folder === s.sent ? 'SENT' : 'DRAFT'],
          ...(row.internalDate ? { internalDate: String(new Date(row.internalDate).getTime()) } : {}),
          payload: { mimeType: 'text/plain', headers },
        };
      }),
    );
  }
  return {
    namespace,
    search: beside.search,
    close() {
      beside.close();
      close();
    },
    async profile() {
      if (!client?.usable) {
        close();
        const opened = connect();
        client = opened;
        opened.on('error', () => opened.close());
        await opened.connect();
      }
      const box = await select(s.label);
      validity = String(box.uidValidity);
      next = box.uidNext;
      return { emailAddress: s.address, historyId: validity + ':' + next };
    },
    async changes(cursor) {
      latest.clear();
      const [epoch, start] = cursor?.split(':') ?? [];
      if (cursor && epoch !== validity) return;
      const refs = new Map<string, string>();
      // UIDNEXT is the exclusive bound. Avoid reversed ranges (n:* can include an old UID).
      if (next > Number(start ?? 1)) {
        const found = await search({
          uid: (start ?? 1) + ':' + (next - 1),
          deleted: false,
          ...(cursor ? {} : { since: new Date(Date.now() - s.rescan_days * 86400000) }),
        });
        for (const n of found.sort((a, b) => a - b)) {
          const m = await read(n);
          if (!m) continue;
          latest.set(m.threadId, n);
          refs.set(m.id, m.threadId);
        }
      }
      return { refs, checkpoint: validity + ':' + next };
    },
    async thread(thread, parent) {
      if (parent) return related(s.sent, parent, parent);
      const n = latest.get(thread);
      if (!n) return [];
      const box = await select(s.label);
      if (String(box.uidValidity) !== validity) throw new Error('Mailbox changed');
      const m = await read(n);
      if (!m || m.threadId !== thread) return [];
      const id = header(m.payload, 'message-id');
      const root =
        header(m.payload, 'references').match(messageId)?.[0] ??
        header(m.payload, 'in-reply-to').match(messageId)?.[0] ??
        id;
      if (!messageId.test(id)) return [];
      const sent = await related(s.sent, root, id);
      const drafts = await related(s.drafts, root, id);
      if (sent.some((row) => header(row.payload, 'in-reply-to') === id)) return [...sent, ...drafts];
      return [...sent, ...drafts, m];
    },
    async drafts(_to, parent) {
      await select(s.drafts);
      const found = await search({ deleted: false, header: { 'in-reply-to': parent } });
      const box = await select(s.drafts);
      const all = [];
      for (const n of found) {
        const message = await read(n);
        if (message) all.push({ draft: randomUUID(), stamp: `${box.uidValidity}:${n}`, message });
      }
      return all;
    },
    async exists(_ref, parent) {
      await select(s.drafts);
      return (await search({ deleted: false, header: { 'in-reply-to': parent } })).length > 0;
    },
    async create(mail, address, text, permit) {
      await handOver(permit, { thread: mail.thread, text });
      const raw = Buffer.from(draft(mail, address, text).message.raw, 'base64url');
      const made = await client.append(s.drafts, raw, ['\\Draft']);
      if (!made) throw new Error('Draft append failed');
      // A mail in a folder never changes: an edited draft is another one, with another number.
      const stamp = made.uid && made.uidValidity ? `${made.uidValidity}:${made.uid}` : undefined;
      return { draft: randomUUID(), stamp };
    },
    async unchanged(_draft, _parent, stamp) {
      const [epoch, n] = stamp.split(':');
      const box = await select(s.drafts);
      return String(box.uidValidity) === epoch ? read(Number(n)) : undefined;
    },
    async remove(_draft, _parent, stamp) {
      const [epoch, n] = stamp.split(':');
      const box = await client.mailboxOpen(s.drafts, { readOnly: false });
      if (String(box.uidValidity) !== epoch || !(await read(Number(n)))) return false;
      return client.messageDelete(String(n), uid);
    },
    async wait(signal) {
      const box = await select(s.label);
      if (box.uidNext !== next || String(box.uidValidity) !== validity || signal.aborted) return;
      const ms = s.poll_seconds * 1000;
      if (!client.capabilities.has('IDLE')) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, ms);
          signal.addEventListener('abort', finish, { once: true });
        });
        return;
      }
      // End IDLE on EXISTS or the periodic reconciliation tick. NOOP issues DONE first.
      const wake = () => {
        void client.noop().catch(close);
      };
      client.once('exists', wake);
      signal.addEventListener('abort', close, { once: true });
      const timer = setTimeout(wake, ms);
      try {
        if ((await client.idle()) === false) throw new Error('IDLE failed');
      } finally {
        clearTimeout(timer);
        client.off('exists', wake);
        signal.removeEventListener('abort', close);
      }
    },
  };
}
