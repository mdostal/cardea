import { randomUUID } from 'node:crypto';
import type { FetchMessageObject, ImapFlow, MessageStructureObject, SearchObject } from 'imapflow';
import PostalMime from 'postal-mime';
import { handOver } from '../../../outgoing/permit.js';
import type { MailApi } from '../gmail/channel.js';
import {
  draft,
  firstMessageId,
  header,
  isOurs,
  type Message,
  partOfHtml,
  wordsOfHtml,
  written,
} from '../gmail/mail.js';
import type { ImapConfig } from './descriptor.js';
import { mailFinder } from './finder.js';
import { hash, mailSearch, rootOf, sentId } from './search.js';

const maxBytes = 2 * 1024 * 1024;
/** A large mail with more texts than this is not read. */
const maxTexts = 20;
const uid = { uid: true } as const;

/** The texts a reader sees in a mail, never its attachments: of alternatives the plain one, otherwise all of them. */
function textsIn(node: MessageStructureObject): MessageStructureObject[] {
  const children = node.childNodes ?? [];
  if (node.type === 'multipart/alternative') {
    const all = children.map(textsIn).filter((texts) => texts.length > 0);
    const plain = all.find((texts) => texts.every((text) => text.type === 'text/plain'));
    return plain ?? all.at(-1) ?? [];
  }
  if (node.type.startsWith('multipart/')) return children.flatMap(textsIn);
  const named = node.disposition === 'attachment' || node.dispositionParameters?.filename || node.parameters?.name;
  return !named && /^text\/(?:plain|html)$/.test(node.type) ? [node] : [];
}
const parse = (source: Buffer) => PostalMime.parse(source, { forceRfc822Attachments: true });
type Parsed = Awaited<ReturnType<typeof parse>>;
const wordsIn = ({ text, html }: Parsed) => (text?.trim() ? text : wordsOfHtml(html ?? ''));
/** Several texts in one, of which a quote may end the first or a picture be the one that counts: read part by part. */
const inParts = ({ headers, html }: Parsed, text: string) =>
  /^multipart\/(?!alternative)/i.test(headers.find(({ key }) => key === 'content-type')?.value.trim() ?? '') &&
  (/<img\b/i.test(html ?? '') || written(text).length < text.replaceAll('\r', '').trim().length);
/** The headers of a mail that cannot be parsed as a whole; without any, nobody can say whose it is. */
async function headersIn(source: Buffer | undefined): Promise<Parsed | undefined> {
  const end = source?.indexOf('\r\n\r\n') ?? -1;
  return source && parse(end < 0 ? source : source.subarray(0, end + 4)).catch(() => undefined);
}

// The runner serializes mailbox operations. Never select another folder during a FETCH.
export function imapApi(s: ImapConfig, connect: () => ImapFlow): MailApi {
  let client: ImapFlow;
  let validity: string;
  let next: number;
  const latest = new Map<string, number>();
  const namespace = JSON.stringify(['imap', s.host, s.port, s.label]);
  const close = () => client?.close();
  const beside = mailSearch(s, connect);
  const finder = mailFinder(s, connect);
  async function select(folder: string) {
    return client.mailboxOpen(folder, { readOnly: true });
  }
  async function search(query: SearchObject) {
    const found = await client.search(query, { ...uid, strict: true });
    if (!found) throw new Error('Mailbox search failed');
    return found;
  }
  /** One mail. When its text cannot be read it comes with its headers alone, so that it is not passed over. */
  async function read(n: number): Promise<Message | undefined> {
    const row = await client.fetchOne(
      n,
      { source: { start: 0, maxLength: maxBytes + 1 }, internalDate: true, flags: true },
      uid,
    );
    if (!row || row.flags?.has('\\Deleted')) return;
    let parsed: Parsed | undefined;
    let text: string | undefined;
    if (row.source && row.source.length <= maxBytes) {
      parsed = await parse(row.source).catch(() => undefined);
      text = parsed && wordsIn(parsed);
      if (parsed && text && inParts(parsed, text)) {
        const parts = await textOfParts(n);
        text = parts === undefined ? '' : parts || text;
      }
    } else text = await textOfParts(n);
    parsed ??= await headersIn(row.source);
    const headers = (parsed?.headers ?? []).map(({ key, value }) => ({
      name: key,
      value: key === 'subject' ? (parsed?.subject ?? value) : value,
    }));
    const payload = {
      headers,
      mimeType: 'text/plain',
      ...(text === undefined ? {} : { body: { data: Buffer.from(text).toString('base64url') } }),
    };
    return {
      id: validity + '_' + n,
      threadId: hash(rootOf(payload) ?? `${validity}_${n}`),
      labelIds: labelsOf(row),
      payload,
      internalDate: dateOf(row),
    };
  }
  /** The texts of a mail one by one, without its attachments; undefined when one of them cannot be read. */
  async function textOfParts(n: number): Promise<string | undefined> {
    const row = await client.fetchOne(n, { bodyStructure: true }, uid);
    const texts = row && row.bodyStructure ? textsIn(row.bodyStructure) : [];
    const size = texts.reduce((sum, text) => sum + (text.size ?? Number.POSITIVE_INFINITY), 0);
    // Of a mail in one piece it is the text itself that is too large.
    if (texts.length === 0 || texts.length > maxTexts || size > maxBytes || texts.some((text) => !text.part)) return;
    const parts = texts.map((text) => text.part ?? '');
    const got = await client.fetchOne(n, { bodyParts: parts.flatMap((part) => [`${part}.mime`, part]) }, uid);
    if (!got) return;
    const words: string[] = [];
    for (const part of parts) {
      const head = got.bodyParts?.get(`${part}.mime`);
      const body = got.bodyParts?.get(part);
      if (!head || !body) return;
      const gap = head.toString('latin1').endsWith('\r\n\r\n') ? '' : '\r\n';
      const one = await parse(Buffer.concat([head, Buffer.from(gap), body])).catch(() => undefined);
      if (one === undefined) return;
      const said = one.text?.trim() ? written(one.text) : partOfHtml(one.html ?? '');
      if (said === undefined) return;
      words.push(said);
    }
    return words.filter(Boolean).join('\n');
  }
  const dateOf = ({ internalDate }: FetchMessageObject) =>
    internalDate ? String(new Date(internalDate).getTime()) : undefined;
  function labelsOf({ flags }: FetchMessageObject): string[] {
    const labels = [s.label];
    if (flags?.has('\\Draft')) labels.push('DRAFT');
    if (flags?.has('$Junk')) labels.push('SPAM');
    return labels;
  }
  async function related(folder: string, root: string, parent = root) {
    const box = await select(folder);
    const ids = await search({
      deleted: false,
      or: [{ header: { references: root } }, { header: { 'in-reply-to': parent } }, { header: { 'message-id': root } }],
    });
    if (!ids.length) return [];
    const rows = await client.fetchAll(
      ids,
      {
        // Whose a mail of the inbox is shows its headers; ours and drafts are only matched.
        headers: folder === s.label ? true : ['In-Reply-To', 'Message-ID', 'References', 'Auto-Submitted'],
        internalDate: true,
        flags: true,
      },
      uid,
    );
    return Promise.all(
      rows.map(async (row) => {
        const mail = await PostalMime.parse(row.headers ?? Buffer.alloc(0));
        const headers = mail.headers.map(({ key, value }) => ({ name: key, value }));
        return {
          id:
            folder === s.sent
              ? sentId(s, String(box.uidValidity), row.uid, headers)
              : folder === s.label
                ? `${box.uidValidity}_${row.uid}`
                : String(row.uid),
          threadId: hash(root),
          labelIds: folder === s.label ? labelsOf(row) : [folder === s.sent ? 'SENT' : 'DRAFT'],
          internalDate: dateOf(row),
          payload: { mimeType: 'text/plain', headers },
        };
      }),
    );
  }
  return {
    namespace,
    search: beside.search,
    find: finder.find,
    open: finder.open,
    close() {
      beside.close();
      finder.close();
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
      // One without an id of its own, as some machines write them, still belongs to the thread it names.
      const id = firstMessageId(header(m.payload, 'message-id'));
      const root = rootOf(m.payload);
      // Nothing names this mail, so nothing belongs to it.
      if (root === undefined) return [m];
      const others = (await related(s.label, root, id)).filter((row) => row.id !== m.id);
      const sent = await related(s.sent, root, id);
      const drafts = await related(s.drafts, root, id);
      if (id !== undefined && sent.some((row) => isOurs(row) && header(row.payload, 'in-reply-to') === id))
        return [...sent, ...drafts];
      // Those before it, as they came; the headers say which there are, and `whole` reads what nobody read yet.
      const before = [...others, ...sent].sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
      return [...before, ...drafts, m];
    },
    async whole(message) {
      const box = await select(s.label);
      const [epoch, n] = message.id.split('_');
      if (String(box.uidValidity) !== epoch) throw new Error('Mailbox changed');
      const whole = await read(Number(n));
      return whole && { ...whole, threadId: message.threadId };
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
