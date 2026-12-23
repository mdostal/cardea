import { config, fakeImap } from '../../support/fake-imap.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

export const harness: MessageHarnessFile = {
  id: 'channel.imap',
  async create() {
    const { channel, time, post, appended } = fakeImap();
    const { parts } = channel;
    post('Initial thread');
    let thread = { id: '' };
    await channel.poll(async (e) => {
      thread = e.thread;
    });
    async function incoming(text: string, headers = '', sender?: string, attachment = false) {
      await time.first;
      if (disposed) return;
      const ref = post(text, headers, sender, attachment);
      await time.advance();
      return ref;
    }
    let disposed = false;
    const dispose = parts.dispose;
    parts.dispose = async () => {
      disposed = true;
      await dispose();
    };
    return {
      parts,
      thread,
      person: (text, opts) => incoming(text, '', undefined, !!opts?.attachments),
      async own(text) {
        await incoming(text, '', config.address);
      },
      async automated(text) {
        await incoming(text, 'Auto-Submitted: auto-generated\r\n');
      },
      delivered: () => appended.map((d) => Buffer.from(d.raw.split('\r\n\r\n')[1] ?? '', 'base64').toString()),
      dispose: parts.dispose,
    };
  },
};
