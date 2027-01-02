// PANT-4527 over the whole service, with a runtime that answers in words: what is said to somebody else gets no answer,
// also when nobody's name is known. Scripted meetings on a clock of their own, invented names.
import { afterEach, describe, expect, it } from 'vitest';
import { UNNAMED_SPEAKER } from '../../src/contracts/meeting.js';
import { meetingNotPersonLine } from '../../src/meetings/behaviour/lines.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { type BehaviourHome, behaviourHome, type MeetingOptions, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const NAME = 'Example Studio';
const GUEST = 'Riley Example';
const OTHER = 'Dana Sample';
const HELPS = 'Happy to help with that.';

/** In the meeting, with this many others by the count of the way in. */
async function withOthers(others: number, opts: MeetingOptions = {}): Promise<BehaviourHome> {
  h = await behaviourHome({
    decisions: [talk(HELPS), talk('The plan is on page two.'), talk('It starts on Monday.')],
    ...opts,
    settings: { 'meetings.stance': 'meeting', ...opts.settings },
  });
  await h.arrive();
  h.media().people(others);
  await h.quiet();
  return h;
}

describe('two or more others are a group, named or not', () => {
  for (const stance of ['meeting', 'host', 'screen', 'auto'])
    it(`${stance}: nothing without its name, from the first word, and its name gets an answer`, async () => {
      const home = await withOthers(2, { settings: { 'meetings.stance': stance } });
      for (const line of ['So, what do you think of the gate?', 'Can you show us the green one?', 'I like it.'])
        expect(await home.say(line, UNNAMED_SPEAKER), line).toEqual([]);
      expect(home.modelRequests()).toHaveLength(0);
      expect((await home.say(`${NAME}, what can you help us with?`, UNNAMED_SPEAKER)).length).toBe(1);
    });

  it('the next turn after its own question is the answer, the one after that is not', async () => {
    const home = await withOthers(3, {
      decisions: [talk('Which gate do you mean?'), talk('Thank you, the green one.')],
    });
    expect(await home.say(`${NAME}, can you write down the price of the gate?`, GUEST)).toEqual([
      'Which gate do you mean?',
    ]);
    expect(await home.say('The green one at the back.', OTHER)).toEqual(['Thank you, the green one.']);
    expect(await home.say('And what about the fence?', GUEST)).toEqual([]);
  });

  it('its question is over once somebody said something else', async () => {
    const home = await withOthers(2, { decisions: [talk('Which gate do you mean?'), talk('Noted.')] });
    await home.say(`${NAME}, can you write down the price of the gate?`, GUEST);
    // Said to somebody else by name, it is no answer to the question either.
    expect(await home.say(`Dana, can you look that up?`, GUEST)).toEqual([]);
    expect(await home.say('I will look it up after lunch.', OTHER)).toEqual([]);
  });

  it('one of them left: it is a talk with one person again', async () => {
    const home = await withOthers(2);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([]);
    home.media().people(1);
    await home.quiet();
    expect(await home.say('What can you help me with?', GUEST)).toEqual([HELPS]);
  });
});

describe('one guest and no operator', () => {
  it('is answered without its name; not when they call somebody else by name', async () => {
    const home = await withOthers(1);
    expect(await home.say('What can you help me with?', GUEST)).toEqual([HELPS]);
    const asked = home.modelRequests().length;
    expect(await home.say('Anna, can you close the door, please?', GUEST)).toEqual([]);
    expect(await home.say('Sam, do you speak German?', GUEST)).toEqual([]);
    expect(home.modelRequests()).toHaveLength(asked);
    expect(await home.say('Sorry about that. Where is the plan?', GUEST)).toEqual(['The plan is on page two.']);
  });

  it('two sound outputs, and two labels, of one guest are no group', async () => {
    const home = await withOthers(1);
    expect(await home.say('What can you help me with?', GUEST)).toEqual([HELPS]);
    expect(await home.say('And where is the plan?', 'Riley (phone)')).toEqual(['The plan is on page two.']);
    expect(await home.say('And when does it start?', UNNAMED_SPEAKER)).toEqual(['It starts on Monday.']);
  });
});

describe('always answered, also in a group', () => {
  it('whether it is a person', async () => {
    const home = await withOthers(3);
    expect(await home.say('Wait, are you a real person?', GUEST)).toEqual([meetingNotPersonLine(NAME, NAME)]);
    expect(await home.say('Is the assistant a bot?', OTHER)).toEqual([meetingNotPersonLine(NAME, NAME)]);
    expect(await home.say('Is that a person?', OTHER)).toEqual([]);
    expect(await home.say('Dana, are you a real person?', GUEST)).toEqual([]);
    expect(home.modelRequests()).toHaveLength(0);
  });

  it('"stop recording"', async () => {
    const home = await withOthers(3);
    const [told] = await home.say('Could you stop recording, please?', GUEST);
    expect(told).toContain(STOP_ACKNOWLEDGEMENT);
  });
});

it('its name, written the wrong way by the recognizer, is its name', async () => {
  const home = await withOthers(2, { settings: { 'meetings.display_name': 'Robin' } });
  expect(await home.say('Robert, what can you help us with?', GUEST)).toEqual([]);
  expect(await home.say('Robyn, what can you help us with?', GUEST)).toEqual([HELPS]);
  await home.leave();
  // What was heard is what the record says.
  expect((await home.record()).lines.map(({ text }) => text)).toContain('Robyn, what can you help us with?');
});
