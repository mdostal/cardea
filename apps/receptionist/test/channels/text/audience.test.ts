// C4.11 (c4-channel-message-contract): a channel for the operator only holds no conversation with
// anyone else; each person is told once, and nothing reaches the model.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_LINES } from '../../../src/channels/text/index.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.11 audience', () => {
  it('operator-only channels hold no conversation', async () => {
    rig = await textRig({ audience: 'operator_only' });
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello?' });
    await rig.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Is anyone there?' });
    await rig.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Hello again.' });
    await rig.post({ thread: 'D-charlie', from: 'U-charlie', text: 'A question, please.' });

    // Each person gets the line once, and nothing else happens.
    expect(rig.platform.delivered.map((d) => [d.threadId, d.text])).toEqual([
      ['D-alpha', TEXT_LINES.operatorOnly],
      ['D-bravo', TEXT_LINES.operatorOnly],
      ['D-charlie', TEXT_LINES.operatorOnly],
    ]);
    expect(rig.ofType('session.started')).toHaveLength(0);
    expect(rig.model.requests).toHaveLength(0);
    expect(rig.notes.filter((n) => n.note === 'audience_refused')).toHaveLength(4);

    // The audience is asked on every message: once it is guests, the next message begins a session.
    rig.audience.now = 'guests';
    await rig.post({ thread: 'D-bravo', from: 'U-bravo', text: 'And now?' });
    expect(rig.ofType('session.started')).toHaveLength(1);
    expect(rig.model.requests).toHaveLength(1);
    expect(rig.texts('D-bravo')).toEqual([TEXT_LINES.operatorOnly, 'Thank you, noted.']);
  });
});
