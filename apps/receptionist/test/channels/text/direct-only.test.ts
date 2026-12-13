// C4.9 (c4-channel-message-contract): a shared channel holds no conversation; a mention gets one fixed
// line per thread, and everything else there is ignored.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_LINES } from '../../../src/channels/text/index.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.9 direct only', () => {
  it('shared channels get one fixed line', async () => {
    rig = await textRig();
    const shared = { thread: 'C-shared', direct: false };
    await rig.post({ ...shared, from: 'U-alpha', mention: true, text: 'Hey receptionist, can you help?' });
    await rig.post({ ...shared, from: 'U-bravo', mention: true, text: 'Receptionist, answer me too.' });
    await rig.post({ ...shared, from: 'U-charlie', text: 'Unrelated chatter in the channel.' });

    expect(rig.platform.delivered).toEqual([
      { threadId: 'C-shared', text: TEXT_LINES.mention, messageRef: expect.any(String) },
    ]);
    expect(rig.ofType('session.started')).toHaveLength(0);
    expect(rig.model.requests).toHaveLength(0);
    expect(await rig.calls()).toHaveLength(0);
    expect(rig.notes).toEqual([
      { note: 'mention_answered', threadId: 'C-shared' },
      { note: 'ignored_shared', threadId: 'C-shared' },
    ]);
  });
});
