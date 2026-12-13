// C4.2 (c4-channel-message-contract): one session per thread and author, one turn per message.
import { afterEach, describe, expect, it } from 'vitest';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.2 text sessions', () => {
  it('one session per thread and author', async () => {
    let n = 0;
    rig = await textRig({ answer: () => ({ say: `Reply ${++n}.`, action: null }) });
    for (const text of ['Hello there.', 'I have a question.', 'About a project.']) {
      await rig.post({ thread: 'D-alpha', from: 'U-alpha', text });
    }

    // One session, three turns in order, each answered in the same thread.
    const begun = rig.ofType('session.started');
    expect(begun).toHaveLength(1);
    expect(rig.model.requests).toHaveLength(3);
    const last = rig.model.requests[2];
    const said = JSON.stringify([last?.history, last?.input]);
    const order = ['Hello there.', 'I have a question.', 'About a project.'].map((t) => said.indexOf(t));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(rig.platform.delivered).toEqual([
      { threadId: 'D-alpha', text: 'Reply 1.', messageRef: expect.any(String) },
      { threadId: 'D-alpha', text: 'Reply 2.', messageRef: expect.any(String) },
      { threadId: 'D-alpha', text: 'Reply 3.', messageRef: expect.any(String) },
    ]);

    // A second author in another thread: a separate session, keyed on a different contact.
    await rig.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Hi, a separate question.' });
    const all = rig.ofType('session.started');
    expect(all).toHaveLength(2);
    expect(all[1]?.sessionId).not.toBe(all[0]?.sessionId);
    expect(rig.texts('D-bravo')).toEqual(['Reply 4.']);
    expect(all[0]?.data.contactId).not.toBe(all[1]?.data.contactId);
    expect(all.map((e) => e.data.mode)).toEqual(['message_only', 'message_only']);
  });
});
