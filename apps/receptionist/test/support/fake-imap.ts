import { EventEmitter } from 'node:events';
import type { FetchQueryObject, ImapFlow, SearchObject } from 'imapflow';
import { gmailChannel, type MailboxContext } from '../../src/adapters/channel/gmail/channel.js';
import { imapApi } from '../../src/adapters/channel/imap/api.js';
import { ImapSettings } from '../../src/adapters/channel/imap/descriptor.js';
import { fakeGmail, intervals } from './fake-gmail.js';
import { mailboxStub } from './mailbox.js';
import { openGate } from './permits.js';

export const config = ImapSettings.parse({
  host: 'imap.example.org',
  address: 'desk@example.org',
  operator: 'Alex',
  organisation: 'Sample Studio',
  auth_server: 'mx.example.org',
});

const headOf = (raw: Buffer) => raw.toString('latin1').split('\r\n\r\n', 1)[0] ?? '';
/** The parts of a mail as a server lists them, one level deep, and their bytes by number. */
function taken(raw: Buffer) {
  const text = raw.toString('latin1');
  const boundary = /boundary=(\S+)/.exec(headOf(raw))?.[1];
  const bodyParts = new Map<string, Buffer>();
  if (boundary === undefined) return { bodyStructure: { type: 'text/plain', size: raw.length }, bodyParts };
  const childNodes = text
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((piece, n) => {
      const [head = '', ...rest] = piece.replace(/^\r\n|\r\n$/g, '').split('\r\n\r\n');
      const body = rest.join('\r\n\r\n');
      bodyParts
        .set(`${n + 1}.mime`, Buffer.from(`${head}\r\n\r\n`, 'latin1'))
        .set(`${n + 1}`, Buffer.from(body, 'latin1'));
      return {
        part: `${n + 1}`,
        type: /content-type: ([^;\s]+)/i.exec(head)?.[1] ?? '',
        size: body.length,
        disposition: /content-disposition: (\w+)/i.exec(head)?.[1],
      };
    });
  return { bodyStructure: { type: 'multipart/mixed', childNodes }, bodyParts };
}

/** `keepsDrafts`: what is appended to Drafts is there afterwards, as in a real mailbox. */
export function fakeImap(overrides: Partial<MailboxContext> = {}, keepsDrafts = false) {
  const { storage, kv } = fakeGmail();
  const time = intervals();
  const inbox: Buffer[] = [];
  const appended: { folder: string; raw: string; flags: string[] }[] = [];
  const searches: SearchObject[] = [];
  const kept = new Map<number, Buffer>();
  let folder = '';
  let done: () => void = () => {};
  const client = Object.assign(new EventEmitter(), {
    usable: true,
    epoch: 7,
    capabilities: new Map<string, boolean>(),
    idles: 0,
    sent: [] as string[],
    drafts: [] as string[],
    async connect() {
      this.usable = true;
    },
    close() {
      this.usable = false;
      done();
    },
    async idle() {
      this.idles++;
      await new Promise<void>((r) => {
        done = r;
      });
    },
    async noop() {
      done();
    },
    async mailboxOpen(path: string) {
      folder = path;
      return { uidValidity: BigInt(this.epoch), uidNext: inbox.length + 1 };
    },
    async search(q: SearchObject) {
      if (folder !== 'INBOX') return (folder === 'Sent' ? this.sent : this.drafts).map((_, i) => i + 1);
      if (q.or) {
        const ids = q.or.flatMap(({ header }) => Object.entries(header ?? {}));
        const has = (raw: Buffer) =>
          headOf(raw)
            .split('\r\n')
            .some((line) =>
              ids.some(([name, id]) => line.toLowerCase().startsWith(`${name}:`) && line.includes(`${id}`)),
            );
        return inbox.flatMap((raw, i) => (has(raw) ? [i + 1] : []));
      }
      searches.push(q);
      const [start, end] = String(q.uid).split(':').map(Number);
      return inbox.map((_, i) => i + 1).filter((n) => n >= (start ?? 1) && n <= (end ?? 0));
    },
    async fetchOne(uid: number, query: FetchQueryObject = {}) {
      if (folder === 'Drafts') {
        const source = kept.get(uid);
        return source && { source, internalDate: new Date(10000), flags: new Set(['\\Draft']) };
      }
      const raw = inbox[uid - 1];
      if (raw && (query.bodyStructure || query.bodyParts)) return taken(raw);
      const { maxLength } = typeof query.source === 'object' ? query.source : {};
      return { source: raw?.subarray(0, maxLength), internalDate: new Date(10000) };
    },
    async fetchAll(uids: number[]) {
      if (folder === 'INBOX')
        return uids.map((uid) => ({
          uid,
          headers: Buffer.from(`${headOf(inbox[uid - 1] ?? Buffer.alloc(0))}\r\n\r\n`, 'latin1'),
          internalDate: new Date(10000),
        }));
      return (folder === 'Sent' ? this.sent : this.drafts).map((h, i) => ({
        uid: i + 1,
        headers: Buffer.from(h + '\r\n\r\n'),
      }));
    },
    async append(folder: string, raw: Buffer, flags: string[]) {
      appended.push({ folder, raw: raw.toString(), flags });
      if (keepsDrafts && folder === 'Drafts') {
        kept.set(appended.length, raw);
        this.drafts.push(`In-Reply-To: ${/In-Reply-To: (.*)/.exec(raw.toString())?.[1]}`);
      }
      return { uid: appended.length, uidValidity: BigInt(this.epoch) };
    },
    async messageDelete(range: string) {
      kept.delete(Number(range));
      this.drafts.splice(0);
      return true;
    },
  });
  function post(text: string, extra = '', sender = 'guest@example.org', attachment = false) {
    const body = attachment
      ? 'Content-Type: multipart/mixed; boundary=part\r\n\r\n--part\r\nContent-Type: text/plain\r\n\r\n' +
        text +
        '\r\n--part\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=file.txt\r\n\r\nprivate attachment\r\n--part--'
      : 'Content-Type: text/plain\r\n\r\n' + text;
    inbox.push(
      Buffer.from(
        'From: ' +
          sender +
          '\r\nMessage-ID: <m' +
          (inbox.length + 1) +
          '@example.org>\r\nSubject: Question\r\n' +
          extra +
          body,
      ),
    );
    return client.epoch + '_' + inbox.length;
  }
  /** A mail as its bytes stand on the server. */
  const postRaw = (raw: string) => `${client.epoch}_${inbox.push(Buffer.from(raw))}`;
  const api = imapApi(config, () => client as unknown as ImapFlow);
  const ctx: MailboxContext = {
    audience: () => 'guests',
    gate: openGate,
    stayOut: async () => false,
    async settled() {},
    resume() {},
    onError(e) {
      throw e;
    },
    mailbox: mailboxStub({
      async hold() {
        return 'held';
      },
      async finish() {},
    }),
    ...overrides,
  };
  const channel = gmailChannel({ ...api, wait: time.wait }, storage, config, ctx);
  return { channel, api, client, kv, storage, ctx, time, post, postRaw, appended, searches, kept };
}
