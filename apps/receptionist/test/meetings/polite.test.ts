// PANT-4528 over the whole service: with the operator there it takes part politely. It answers its name, holds back
// otherwise, and now and then adds one short thing in a real pause. Scripted meetings, invented names and sentences.
import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingHearingSample } from '../../src/contracts/meeting.js';
import { MEETING_QUIET_LINE } from '../../src/meetings/behaviour/lines.js';
import { REMARK_NOTICE, REMARKS_MAX } from '../../src/meetings/behaviour/remark.js';
import { markSent } from '../../src/meetings/sent-for.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, type MeetingOptions, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const NAME = 'Example Studio';
const OPERATOR = 'Avery Example';
const GUEST = 'Riley Sample';
const FACT = 'The paint needs two days to dry.';

/** The operator and a guest are there; the page looks who speaks, five times a second. */
async function withThem(opts: MeetingOptions = {}, shows = true) {
  const home = await behaviourHome({
    ...opts,
    settings: {
      'meetings.with_operator': 'polite',
      'meetings.cover.operator_names': OPERATOR,
      ...opts.settings,
    },
  });
  h = home;
  let look: ((sample: MeetingHearingSample) => void) | undefined;
  home.link.textExtras = () => ({
    onRoster: (cb) => cb([OPERATOR, GUEST], true),
    onPeople: (cb) => cb(2),
    ...(shows
      ? {
          onHearing: (cb: (sample: MeetingHearingSample) => void) => {
            look = cb;
          },
        }
      : {}),
  });
  await expect.poll(() => home.meetingId()).not.toBe('');
  const id = await home.meetingId();
  await home.withStore((_meetings, store) => markSent(store, id, 'calendar-1', home.clock.now()));
  await home.arrive();
  const sees = (othersSpeaking: boolean) => look?.({ captionsOn: true, othersSpeaking });
  return Object.assign(home, {
    id,
    sees,
    /** Nobody says a thing. */
    async silence(ms: number) {
      for (let gone = 0; gone < ms; gone += 1_000) {
        sees(false);
        await home.pass(1_000);
      }
    },
    /** Somebody speaks for two seconds; the words come just after. What it said by then. */
    async talks(text: string, speaker = GUEST): Promise<string[]> {
      for (let i = 0; i < 2; i += 1) {
        sees(true);
        await home.pass(1_000);
      }
      sees(false);
      return home.say(text, speaker);
    },
    how: async () => (await home.service.call('meetings.stance.status', { slug: SLUG, id })).body.data.meeting,
  });
}
type Room = Awaited<ReturnType<typeof withThem>>;

/** Three minutes in which they talk, so that a remark could come. */
async function later(home: Room) {
  for (const who of [GUEST, OPERATOR, GUEST]) {
    await home.talks('So, the garden, and then', who);
    await home.pass(MINUTE);
  }
}

describe('it holds back', () => {
  it('opens with one short line, and answers only its name; the same person then goes on without it', async () => {
    const home = await withThem({
      settings: { 'meetings.opening_line': `Hello from ${NAME}! I brought snacks. Who do we have here?` },
      decisions: [talk('It is on page two. Which page are you on?'), talk('Page two, at the top.'), talk('On Monday.')],
    });
    expect(await home.how()).toMatchObject({ stance: 'meeting', stance_from: 'operator', operator: 'seen' });
    expect(home.spoken()).toEqual([`Hello from ${NAME}! I take notes. Say "stop recording" and I stop.`]);
    expect(await home.say('What do you think of the plan?', GUEST)).toEqual([]);
    expect(await home.say('Can you help us with the gate?', OPERATOR)).toEqual([]);
    expect(home.modelRequests()).toHaveLength(0);
    expect((await home.say(`${NAME}, where is the plan?`, GUEST)).length).toBe(1);
    expect(await home.say('Where on it, exactly?', GUEST)).toEqual(['Page two, at the top.']);
    // Somebody else says its name first; and one turn of others ends it for the first one, too.
    expect(await home.say('And when does it start?', OPERATOR)).toEqual([]);
    expect(await home.say('And when does it start?', GUEST)).toEqual([]);
    expect(await home.say(`${NAME}, when does it start?`, OPERATOR)).toEqual(['On Monday.']);
    // Not a minute later either.
    await home.pass(MINUTE);
    expect(await home.say('And how long does it take?', OPERATOR)).toEqual([]);
  });

  it('greets nobody who comes, asks for no name and reads none back, also when it takes part', async () => {
    for (const how of ['take_part'] as const) {
      const home = await withThem({
        settings: { 'meetings.with_operator': how, 'meetings.stance': 'host' },
        decisions: [
          { say: 'I wrote that down.', action: null, facts: { name: GUEST } },
          { say: 'May I have your name? It is on page two.', action: null },
          { say: 'I do not know.', action: null },
        ],
      });
      expect(await home.say(`${NAME}, I am ${GUEST}, please note that.`, GUEST)).toEqual(['I wrote that down.']);
      expect(await home.say(`${NAME}, where is the plan?`, GUEST)).toEqual(['It is on page two.']);
      // Where it would lead, "What would help you most right now?" came next.
      expect(await home.say(`${NAME}, what is the price?`, GUEST)).toEqual(['I do not know.']);
      await home.pass(30_000);
      const before = home.spoken().length;
      home.media().signal('participant_joined');
      await home.pass(20_000);
      expect(home.spoken().slice(before).join(' ')).toContain('I take notes');
      expect(home.spoken().slice(before).join(' ')).not.toContain('Welcome');
    }
  });

  it('told to be quiet it only listens from then on, also after a pause; "you can speak again" brings it back', async () => {
    const home = await withThem({ decisions: [talk('It is on page two.'), talk(FACT)] });
    expect(await home.say(`${NAME}, give us a minute, please.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await later(home);
    await home.talks('We start with the paint on Monday.');
    await home.silence(10_000);
    expect(home.modelRequests()).toHaveLength(0);
    expect(await home.say(`${NAME}, where is the plan?`, GUEST)).toEqual(['It is on page two.']);
    expect(await home.say('And where on it?', GUEST)).toEqual([]);
    expect(await home.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await later(home);
    await home.talks('We start with the paint on Monday.');
    await home.silence(6_000);
    expect(home.spoken().at(-1)).toBe(FACT);
  });
});

describe('a remark of its own', () => {
  it('one short thing in a real pause, from what was said; then nothing for three minutes', async () => {
    const home = await withThem({ decisions: [talk(`${FACT} Shall I note that?`), talk('It is on page two.')] });
    await later(home);
    const before = home.spoken().length;
    await home.talks('We paint the fence on Monday.');
    await home.silence(3_000);
    expect(home.spoken()).toHaveLength(before);
    await home.silence(4_000);
    expect(home.spoken().slice(before)).toEqual([FACT]);
    const asked = JSON.stringify(home.modelRequests().at(-1));
    expect(asked).toContain('We paint the fence on Monday.');
    expect(asked).toContain(REMARK_NOTICE.slice(0, 40));
    await home.talks('And the gate on Wednesday.');
    await home.silence(20_000);
    expect(home.spoken().slice(before)).toEqual([FACT]);
    // It is in the record like everything it says, and what they said is there once.
    await home.leave();
    const lines = (await home.record()).lines.map(({ text }) => text);
    expect(lines).toContain(FACT);
    expect(lines.filter((line) => line === 'We paint the fence on Monday.')).toHaveLength(1);
  });

  it('nothing is a normal answer: not a word, and it is not in what the model remembers', async () => {
    const home = await withThem({ decisions: [talk('NOTHING'), talk('It is on page two.')] });
    await later(home);
    const before = home.spoken().length;
    await home.talks('We paint the fence on Monday.');
    await home.silence(20_000);
    expect(home.spoken()).toHaveLength(before);
    expect(home.modelRequests()).toHaveLength(1);
    expect(await home.say(`${NAME}, where is the plan?`, GUEST)).toEqual(['It is on page two.']);
    expect(JSON.stringify(home.modelRequests().at(-1))).not.toContain('NOTHING"');
  });

  it.each([
    ['the model fails', { decisions: [] }],
    ['it wants to end the call', { decisions: [{ say: FACT, action: { type: 'end', reason: 'completed' } }] }],
    ['it only asks something', { decisions: [talk('Shall I note that for you?')] }],
  ])('no fixed line in its place when %s, and the meeting goes on', async (_what, opts) => {
    const home = await withThem(opts as MeetingOptions);
    const before = home.spoken().length;
    for (let i = 0; i < 3; i += 1) {
      await later(home);
      await home.talks('We paint the fence on Monday.');
      await home.silence(8_000);
    }
    expect(home.spoken()).toHaveLength(before);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
  });

  it('dropped when somebody begins to speak before it does, and not said later', async () => {
    const home = await withThem({ decisions: [talk(FACT), talk('It is on page two.')] });
    await later(home);
    const media = home.media();
    const before = home.spoken().length;
    media.holdSpeech = true;
    await home.talks('We paint the fence on Monday.');
    await home.silence(5_000);
    const cut = media.interrupts;
    home.sees(true);
    expect(media.interrupts).toBeGreaterThan(cut);
    media.holdSpeech = false;
    await home.talks('And the gate on Wednesday.');
    await home.silence(30_000);
    expect(
      home
        .spoken()
        .slice(before)
        .filter((line) => line === FACT).length,
    ).toBeLessThanOrEqual(1);
    await home.leave();
    expect((await home.record()).lines.map(({ text }) => text)).not.toContain(FACT);
  });

  it('at most three in a meeting', async () => {
    const home = await withThem({
      decisions: ['One day.', 'Two days.', 'Three days.', 'Four days.', 'Five days.'].map((say) => talk(say)),
    });
    const before = home.spoken().length;
    for (let i = 0; i < REMARKS_MAX + 2; i += 1) {
      await later(home);
      await home.talks('We paint the fence on Monday.');
      await home.silence(6_000);
    }
    expect(home.spoken().slice(before)).toEqual(['One day.', 'Two days.', 'Three days.']);
  });

  it.each([
    ['the page does not show who speaks', {}, false],
    ['it only listens', { settings: { 'meetings.with_operator': 'listen' } }, true],
    ['it takes part as anywhere', { settings: { 'meetings.with_operator': 'take_part' } }, true],
    ['it does not answer to its name', { settings: { 'meetings.answer_to_name': 'false' } }, true],
  ] as const)('none where %s', async (_what, opts, shows) => {
    const home = await withThem({ decisions: [talk(FACT)], ...(opts as MeetingOptions) }, shows);
    await later(home);
    await home.talks('We paint the fence on Monday.');
    await home.silence(10_000);
    expect(home.modelRequests()).toHaveLength(0);
    expect(home.spoken()).not.toContain(FACT);
  });
});

it('without the operator it is as before', async () => {
  const home = await behaviourHome({ settings: { 'meetings.with_operator': 'polite' }, decisions: [talk(FACT)] });
  h = home;
  await home.arrive();
  await home.pass(MINUTE);
  expect(await home.say('How long does the paint dry?', GUEST)).toEqual([FACT]);
});
