// Found in a live rehearsal: a guest left, another came to the same call, and the receptionist said that it could
// not hear anyone and then answered nobody. The time it was alone does not count as time in which it was deaf, and
// people who left do not make a group of the one who is there (PANT-3281).
import { afterEach, describe, expect, it } from 'vitest';
import { DEAF_NOTICE_MS } from '../../src/meetings/behaviour/behaviour.js';
import { MEETING_DEAF_LINE } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const start = async (...says: string[]) => {
  h = await behaviourHome({ decisions: says.map((text) => talk(text)) });
  await h.arrive();
  h.media().people(1);
  return h;
};

describe('people who leave and come back', () => {
  it('answers the next person as it answered the first', async () => {
    const home = await start('We make covers.', 'We open at nine.');
    expect(await home.say('What do you do?', 'Rowan')).toEqual(['We make covers.']);
    home.media().people(0);
    home.media().signal('alone');
    await home.pass(10_000);
    home.media().signal('participant_joined');
    home.media().people(1);
    await home.pass(40_000);
    expect(await home.say('When do you open?', 'Hazel')).toEqual(['We open at nine.']);
  });

  it('answers the one who is left when the other one goes', async () => {
    const home = await start('We make covers.', 'We open at nine.');
    await home.say('What do you do?', 'Rowan');
    home.media().people(2);
    await home.pass(30_000);
    expect(await home.say('The proofs come back on Friday.', 'Hazel')).toEqual([]);
    home.media().people(1);
    expect(await home.say('When do you open?', 'Hazel')).toEqual(['We open at nine.']);
  });

  it('does not say that it cannot hear anyone because it was alone', async () => {
    const home = await start('We make covers.');
    await home.say('What do you do?', 'Rowan');
    home.media().people(0);
    home.media().signal('alone');
    await home.pass(20_000);
    home.media().signal('participant_joined');
    home.media().people(1);
    await home.pass(DEAF_NOTICE_MS - 10_000);
    expect(home.spoken()).not.toContain(MEETING_DEAF_LINE);
  });
});
