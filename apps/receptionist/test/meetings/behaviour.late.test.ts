// J3.141: people who come later are told, too. Where the way in says that somebody came, at that moment;
// where it cannot, when the receptionist is first spoken to and every quarter of an hour.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingAnnouncement } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, NAMES, NOTES_ONLY, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ANNOUNCEMENT = meetingAnnouncement(NAMES, NOTES_ONLY);

describe('late arrivals (J3.141)', () => {
  it('late arrivals are told', async () => {
    h = await behaviourHome({ settings: { 'meetings.listen': 'addressed', 'meetings.greet_arrivals': 'false' } });
    await h.arrive();
    await h.chatter(10);
    expect(h.spoken()).toHaveLength(1);
    h.media().signal('participant_joined');
    h.media().signal('participant_joined');
    await h.pass(5_000);
    expect(h.spoken().slice(1)).toEqual([ANNOUNCEMENT]);
    await h.chatter(18);
    expect(h.spoken()).toHaveLength(2);
    await h.leave();

    // A phone line: it has a voice of its own, and nobody says who comes.
    Object.assign(h.link.abilities, { reports_participants: false });
    h.link.script({ state: 'joined', media: 'runtime' });
    h.script([talk('Yes, I am here.'), talk('I have that.')]);
    await h.inviteAgain({ uid: 'event-0002@example.com' });
    await h.arrive();
    await h.chatter(10);
    expect(h.spoken()).toHaveLength(1);
    expect(await h.say('Example Studio, are you there?')).toEqual([ANNOUNCEMENT, 'Yes, I am here.']);
    expect(await h.say('Example Studio, write that down, please.')).toEqual(['I have that.']);
    const said = h.spoken().length;
    await h.chatter(14);
    expect(h.spoken()).toHaveLength(said);
    await h.chatter(2);
    expect(h.spoken().slice(said)).toEqual([ANNOUNCEMENT]);
    await h.leave();
    const { lines } = await h.record();
    expect(lines.filter(({ text }) => text === ANNOUNCEMENT).map(({ role }) => role)).toEqual([
      'assistant',
      'assistant',
    ]);
  });
});
