import { EventEmitter } from 'node:events';
import type { ImapFlow, SearchObject } from 'imapflow';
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
      searches.push(q);
      const [start, end] = String(q.uid).split(':').map(Number);
      return inbox.map((_, i) => i + 1).filter((n) => n >= (start ?? 1) && n <= (end ?? 0));
    },
    async fetchOne(uid: number) {
      if (folder === 'Drafts') {
        const source = kept.get(uid);
        return source && { source, internalDate: new Date(10000), flags: new Set(['\\Draft']) };
      }
      return { source: inbox[uid - 1], internalDate: new Date(10000) };
    },
    async fetchAll() {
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
  return { channel, api, client, kv, storage, ctx, time, post, appended, searches, kept };
}
