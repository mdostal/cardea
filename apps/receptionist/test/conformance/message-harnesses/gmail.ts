import { gmailChannel } from '../../../src/adapters/channel/gmail/channel.js';
import { fakeGmail, incoming, intervals, settings } from '../../support/fake-gmail.js';
import { mailboxStub } from '../../support/mailbox.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';
export const harness: MessageHarnessFile = {
  id: 'channel.gmail',
  async create() {
    const { fake, api, storage } = fakeGmail();
    const time = intervals();
    let disposed = false;
    let seq = 0;
    const { parts } = gmailChannel(api, storage, settings, {
      audience: () => 'guests',
      stayOut: async () => false,
      wait: time.wait,
      async settled() {},
      resume() {},
      onError(e) {
        throw e;
      },
      mailbox: mailboxStub({
        async hold() {
          throw new Error('Unexpected hold');
        },
        async finish() {},
      }),
    });
    async function post(text: string, labels = ['INBOX'], auto = false, attachments = 0) {
      if (disposed) return;
      const m = incoming(text, 'p' + ++seq, labels);
      if (auto) m.payload.headers?.push({ name: 'Auto-Submitted', value: 'auto-generated' });
      if (attachments)
        m.payload = {
          mimeType: 'multipart/mixed',
          headers: m.payload.headers,
          parts: [m.payload, { mimeType: 'text/plain', filename: 'file', body: { attachmentId: 'a' } }],
        };
      fake.messages = [m];
      await time.advance();
      return m.id;
    }
    // No incoming mail until a person posts. Pre-listen delivery tests use the fixture thread.
    const listen = parts.listen;
    const dispose = parts.dispose;
    parts.dispose = async () => {
      disposed = true;
      await dispose();
    };
    parts.listen = (sink, signal) => {
      fake.messages = [];
      return listen(sink, signal);
    };
    return {
      parts,
      thread: { id: 'thread1' },
      async person(text, opts) {
        await time.first;
        return post(text, undefined, false, opts?.attachments);
      },
      async own(text) {
        await time.first;
        await post(text, ['SENT']);
      },
      async automated(text) {
        await post(text, undefined, true);
      },
      delivered: () => fake.drafts.map((d) => Buffer.from(d.raw.split('\r\n\r\n')[1] ?? '', 'base64').toString()),
      async dispose() {
        disposed = true;
        await parts.dispose();
      },
    };
  },
};
