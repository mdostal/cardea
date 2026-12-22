// J3.89: the operator takes a meeting over with the operations that take a call over. The receptionist is
// silent while a person holds it, says in fixed words who is speaking, and still leaves when it has to.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingLeavingLine, meetingTakeoverLines } from '../../src/meetings/behaviour/lines.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, NAMES, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const LINES = meetingTakeoverLines(NAMES);
const LEAVING = meetingLeavingLine(NAMES.receptionistName);

/** Takes the meeting that is held now; how the other live operations are called on it. */
async function take(home: BehaviourHome) {
  const { session_id } = await home.live();
  const call = (name: string, more: Record<string, unknown> = {}) =>
    home.service.confirmed(name, { slug: SLUG, session_id, ...more });
  expect((await call('calls.live.take')).status).toBe(200);
  expect(home.spoken().at(-1)).toBe(LINES.taken);
  return call;
}

describe('the operator in a meeting (J3.89)', () => {
  it('the operator can take over', async () => {
    h = await behaviourHome({ decisions: [talk('Thank you. What is it about?'), talk('Thank you, I have that.')] });
    await h.arrive();
    await h.say('Hello, this is Riley.');
    // A meeting has no number to put through.
    expect(await h.live()).toMatchObject({ controls: ['say', 'take', 'release', 'end', 'stop_recording'] });

    const call = await take(h);
    const asked = h.modelRequests().length;
    expect(await h.say('Example Studio, are you there?')).toEqual([]);
    expect(await h.say('It is about the proofs.')).toEqual([]);
    expect((await call('calls.live.say', { line: 'Please send the proofs to the desk.' })).status).toBe(200);
    expect(h.spoken().at(-1)).toBe('Please send the proofs to the desk.');
    expect(h.modelRequests()).toHaveLength(asked);
    expect((await call('calls.live.forward')).status).toBeGreaterThanOrEqual(400);

    expect((await call('calls.live.release')).status).toBe(200);
    expect(h.spoken().at(-1)).toBe(LINES.released);
    expect(await h.say('We will send them on Friday.')).toEqual(['Thank you, I have that.']);

    // Held by a person or not, it leaves when somebody asks it to.
    await take(h);
    expect(await h.say('Please leave the meeting.')).toEqual([LEAVING]);
    await h.pass(1500);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    const { lines } = await h.record();
    expect(lines.map(({ role, text }) => [role, text])).toEqual(
      expect.arrayContaining([
        ['assistant', LINES.taken],
        ['operator', 'Please send the proofs to the desk.'],
        ['assistant', LINES.released],
        ['party', 'It is about the proofs.'],
      ]),
    );
  });

  it('a held meeting still ends at its limits, and is not announced over', async () => {
    h = await behaviourHome({ blind: true });
    await h.arrive();
    await take(h);
    const said = [...h.spoken()];
    for (let i = 0; i < 20; i += 1) await h.chatter(1, `Example Studio, what about page ${i + 1}?`);
    expect(h.spoken()).toEqual(said);
    await h.pass(5 * MINUTE);
    expect(await h.over()).toEqual(['ended', 'silent']);
    expect(h.spoken().at(-1)).toBe(LEAVING);
    expect(h.modelRequests()).toHaveLength(0);
  });

  it('ends it with the words of a meeting', async () => {
    h = await behaviourHome();
    await h.arrive();
    const { session_id } = await h.live();
    expect((await h.service.confirmed('calls.live.end', { slug: SLUG, session_id })).status).toBe(200);
    expect(await h.over()).toEqual(['ended', 'operator']);
    expect(h.spoken().at(-1)).toBe(LEAVING);
    expect(h.spoken()).toHaveLength(2);
  });
});
