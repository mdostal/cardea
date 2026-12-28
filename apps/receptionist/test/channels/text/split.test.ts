// C4.6 (c4-channel-message-contract): a long reply is sent as at most three messages, then cut.
import { firstNumberLimits } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Whole sentences of 40 characters each. */
const sentences = (n: number) =>
  Array.from({ length: n }, (_, i) => `This is sentence number ${String(i).padStart(2, '0')} of the reply.`);
/** 900 characters: 21 sentences, then one that fills it up. */
const LONG = `${sentences(21).join(' ')} Finally,${' and so on'.repeat(3)}.`;
/** The engine lets the model say 600 characters at most, and the guard as many when the limits allow it; 573. */
const MODEL_LONG = sentences(14).join(' ');

function expectSplit(sent: readonly string[], whole: string) {
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.length).toBeLessThanOrEqual(3);
  for (const text of sent) {
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.endsWith('.')).toBe(true);
    expect(whole).toContain(text);
  }
  // The rest was cut.
  expect(sent.join(' ').length).toBeLessThan(whole.length);
}

describe('C4.6 long replies', () => {
  it('long replies are split, then cut', async () => {
    expect(LONG.length).toBe(900);
    expect(MODEL_LONG.length).toBe(573);
    rig = await textRig({
      adapter: { maxTextLength: 200 },
      conversationLimits: { ...firstNumberLimits, maxOutputCharsPerTurn: 600 },
      answer: () => ({ say: MODEL_LONG, action: null }),
    });
    const r = rig;

    // A model reply longer than three messages.
    await r.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Tell me everything.' });
    const fromModel = r.texts('D-alpha');
    expectSplit(fromModel, MODEL_LONG);

    // A reply of 900 characters. No one can write one today (the engine stops the model at 600
    // characters, an operator's line at 500), so it goes to the runner's send, which every reply
    // that is not the model's goes through.
    const sessionId = r.ofType('session.started')[0]?.sessionId as string;
    await r.channel.send?.(sessionId, LONG);
    await r.settle();
    const fromSend = r.texts('D-alpha').slice(fromModel.length);
    expectSplit(fromSend, LONG);

    // Each cut is an event on the channel.
    const cut = r.ofType('channel.note').filter((e) => e.data.note === 'reply_cut');
    expect(cut.map((e) => e.data.parts)).toEqual([fromModel.length, fromSend.length]);
    for (const e of cut) {
      expect(e.sessionId).toBe(sessionId);
      expect(e.channel).toEqual({ id: 'channel.text-scripted', kind: 'message' });
    }
  });
});
