// C4.7 (c4-channel-message-contract): an edit or a deletion never rewrites what was answered; an edit
// of a message still waiting for its turn replaces it.
import { afterEach, describe, expect, it } from 'vitest';
import { settled } from '../../support/takeover-rig.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.7 edits and deletions', () => {
  it('edits and deletions', async () => {
    // The model can be held mid-turn, so a second message waits in the queue.
    let release: () => void = () => {};
    let hold = false;
    let n = 0;
    rig = await textRig({
      answer: async () => {
        const reply = `Thank you, noted ${++n}.`;
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        return { say: reply, action: null };
      },
    });
    const r = rig;
    const at = { thread: 'D-alpha', from: 'U-alpha' };
    const first = await r.post({ ...at, text: 'First question.' });
    const second = await r.post({ ...at, text: 'Second question.' });

    // Both were answered: an edit and a deletion change nothing the receptionist holds.
    await r.platform.edit('D-alpha', first, 'Changed question.');
    await r.platform.delete('D-alpha', second);
    await r.settle();
    expect(r.model.requests).toHaveLength(2);

    // A message still waiting for its turn is replaced by its edit.
    hold = true;
    await r.platform.post({ ...at, text: 'Third question.' });
    await settled();
    expect(r.model.requests).toHaveLength(3);
    const fourth = await r.platform.post({ ...at, text: 'Fourth question.' });
    await r.platform.edit('D-alpha', fourth, 'Fourth question, edited.');
    hold = false;
    release();
    await r.settle();

    expect(r.model.requests).toHaveLength(4);
    const last = r.model.requests[3];
    const seen = JSON.stringify([last?.history, last?.input]);
    // The answered transcript is as it was.
    expect(seen).toContain('First question.');
    expect(seen).toContain('Second question.');
    expect(seen).not.toContain('Changed question.');
    // The waiting message was replaced before its turn.
    expect(JSON.stringify(last?.input)).toContain('Fourth question, edited.');
    expect(seen).not.toContain('"Fourth question."');

    // One event for each, on the session.
    const sessionId = r.ofType('session.started')[0]?.sessionId;
    expect(r.ofType('session.started')).toHaveLength(1);
    const notes = r.ofType('channel.note');
    expect(notes.map((e) => e.data.note)).toEqual(['edited_after_answer', 'deleted_after_answer', 'edit_replaced']);
    for (const e of notes) expect(e.sessionId).toBe(sessionId);
    // A note carries no text of the other party.
    expect(JSON.stringify(notes)).not.toContain('question');
  });
});
