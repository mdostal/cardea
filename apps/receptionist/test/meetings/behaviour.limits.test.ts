// J3.139: a meeting has limits of its own. Long talk among other people and a pause do not end it; one
// person who never stops talking to it does, at the limit of turns.
import { afterEach, describe, expect, it } from 'vitest';
import { MEETING_DEAF_LINE } from '../../src/meetings/behaviour/lines.js';
import { compromisedModel, counting } from '../support/compromised-model.js';
import { type BehaviourHome, behaviourHome } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const TURNS = 60;

describe('the limits of a meeting (J3.139)', () => {
  it('a meeting is not a five-minute call', async () => {
    h = await behaviourHome({
      settings: { 'meetings.listen': 'addressed' },
      invitation: { end: new Date(Math.floor(Date.now() / MINUTE) * MINUTE + 61 * MINUTE).toISOString() },
    });
    await h.arrive();
    for (let i = 0; i < 100; i += 1) {
      h.media().hear(`Remark ${i + 1}: the cover comes back this week.`);
      await h.pass(i === 49 ? 3 * MINUTE : 25_000);
    }
    expect(await h.live()).toBeDefined();
    expect((await h.states())[0]).toEqual(['in_meeting', null]);
    expect(h.modelRequests()).toHaveLength(0);
    // Three minutes without a word while people are there: it says once that it cannot hear anyone (PANT-2716).
    expect(h.spoken().slice(1)).toEqual([MEETING_DEAF_LINE]);
    await h.leave();

    h.script(compromisedModel(counting()));
    await h.set('meetings.max_minutes', String(TURNS / 2));
    await h.inviteAgain({ uid: 'event-0002@example.com' });
    await h.arrive();
    let turns = 0;
    for (; turns < TURNS + 5 && h.link.leaveCalls.length < 2; turns += 1) {
      await h.say(`Example Studio, here is thought number ${turns + 1}, what do you say?`);
      await h.pass(5_000);
    }
    expect(turns).toBeGreaterThanOrEqual(TURNS - 1);
    expect(turns).toBeLessThanOrEqual(TURNS + 1);
    expect(await h.over()).toEqual(['ended', 'outcome']);
    const { call } = await h.record();
    expect(call).toMatchObject({ leave_reason: 'outcome', outcome: { kind: 'message_taken', why: 'limit_reached' } });
  });
});
