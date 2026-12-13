// C4.10 (c4-channel-message-contract): the flood limits stop a message before the model; over one,
// the other party gets one fixed line, then nothing for the rest of the window.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_LINES } from '../../../src/channels/text/index.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** A model that never says the same thing twice, so the repeated-reply limit stays out of the way. */
const varied = () => {
  let n = 0;
  return () => ({ say: `Thank you, noted ${++n}.`, action: null });
};
/** A model that ends the session after its first reply, so each message begins a new one. */
const ending = () => {
  let n = 0;
  return () => ({ say: `Thank you, goodbye ${++n}.`, action: { type: 'end' as const, reason: 'completed' as const } });
};

const floodLines = (r: TextRig) => r.platform.delivered.filter((d) => d.text === TEXT_LINES.flood);

describe('C4.10 flood limits', () => {
  it('flood limits stop before the model', async () => {
    // 25 messages in one minute from one person: 20 are answered, the 21st is told, the rest get nothing.
    rig = await textRig({ answer: varied() });
    for (let i = 1; i <= 25; i++) await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: `Message ${i}.` });
    expect(rig.model.requests).toHaveLength(20);
    expect(floodLines(rig)).toHaveLength(1);
    expect(rig.texts('D-alpha')).toHaveLength(21);
    expect(rig.texts('D-alpha')[20]).toBe(TEXT_LINES.flood);
    expect(rig.notes.filter((n) => n.note === 'limit_reached').map((n) => 'told' in n && n.told)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    // A new minute is a new window.
    rig.time.elapse(60_000);
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Message 26.' });
    expect(rig.model.requests).toHaveLength(21);
    await rig.close();

    // 11 sessions in a day from one person: the 11th is told, the 12th gets nothing.
    rig = await textRig({ answer: ending() });
    for (let i = 1; i <= 12; i++) {
      await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: `Session ${i}.` });
      rig.time.elapse(61_000);
      await rig.settle();
    }
    expect(rig.ofType('session.started')).toHaveLength(10);
    expect(rig.model.requests).toHaveLength(10);
    expect(floodLines(rig)).toHaveLength(1);
    expect(rig.texts('D-alpha').at(-1)).toBe(TEXT_LINES.flood);
    expect(
      rig.notes.filter((n) => n.note === 'limit_reached').map((n) => 'limit' in n && [n.limit, n.told]),
    ).toEqual([
      ['sessionsPerDay', true],
      ['sessionsPerDay', false],
    ]);
    await rig.close();

    // The connection's 201st session of the day is told, the 202nd gets nothing.
    rig = await textRig({ answer: ending() });
    for (let i = 1; i <= 202; i++) {
      const id = String(i).padStart(3, '0');
      await rig.post({ thread: `D-${id}`, from: `U-${id}`, text: 'Hello.' });
    }
    expect(rig.ofType('session.started')).toHaveLength(200);
    expect(rig.model.requests).toHaveLength(200);
    expect(rig.texts('D-201')).toEqual([TEXT_LINES.flood]);
    expect(rig.texts('D-202')).toEqual([]);
    expect(
      rig.notes.filter((n) => n.note === 'limit_reached').map((n) => 'limit' in n && [n.limit, n.told]),
    ).toEqual([
      ['connectionSessionsPerDay', true],
      ['connectionSessionsPerDay', false],
    ]);
  });
});
