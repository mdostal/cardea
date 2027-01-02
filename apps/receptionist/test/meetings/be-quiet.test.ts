// PANT-4524 over the whole service: told by the operator to be quiet, it says "Okay." and then answers them alone,
// by its name, and goes on taking notes. Nobody else can make it quiet for longer than its running line, or lift it. Scripted meetings on a clock of their own, invented names.
import { afterEach, describe, expect, it } from 'vitest';
import { UNNAMED_SPEAKER } from '../../src/contracts/meeting.js';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_QUIET_LINE,
  meetingLeavingLine,
  meetingNotPersonLine,
  meetingNotYoursLine,
} from '../../src/meetings/behaviour/lines.js';
import { markSent } from '../../src/meetings/sent-for.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { person } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, type MeetingOptions, talk } from './behaviour-rig.js';
import { kill } from './kill.js';
import { MINUTE } from './store-rig.js';

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});

const NAME = 'Example Studio';
const OPERATOR = 'Avery Example';
const GUEST = 'Riley Example';
const ASK = `${NAME}, be quiet for the rest of the call, please.`;
const HELPS = 'Happy to help with that.';
const NOT_YOURS = meetingNotYoursLine(NAME);

interface Room extends MeetingOptions {
  /** Whose names are on the tiles. */
  tiles?: readonly string[];
  /** The operator did not send it: somebody else's invitation. */
  uninvited?: true;
}

/** A meeting the operator sent it to, with the operator and a guest there; it waits at the door. */
async function atDoor(stance: string, { tiles = [OPERATOR, GUEST], uninvited, ...opts }: Room = {}) {
  const home = await behaviourHome({
    decisions: [talk(HELPS), talk('The plan is on page two.'), talk('It starts on Monday.')],
    ...opts,
    settings: {
      'meetings.stance': stance,
      // What it does where the operator is there is with-operator.test.ts.
      'meetings.with_operator': 'take_part',
      'meetings.cover.operator_names': OPERATOR,
      ...opts.settings,
    },
  });
  open.push(home);
  home.link.textExtras = () => ({ onRoster: (cb) => cb([...tiles], true) });
  if (uninvited === undefined) {
    await expect.poll(() => home.meetingId()).not.toBe('');
    const id = await home.meetingId();
    await home.withStore((_meetings, store) => markSent(store, id, 'calendar-1', home.clock.now()));
  }
  return home;
}

async function inMeeting(stance: string, room: Room = {}): Promise<BehaviourHome> {
  const home = await atDoor(stance, room);
  await home.arrive();
  return home;
}

/** What is stored of it: the kind, or null. */
const quiet = (home: BehaviourHome) =>
  home.withStore(
    async (_meetings, store) =>
      (await store.get<{ quiet: string | null }>('select quiet from meeting_runs'))?.quiet ?? null,
  );

describe('told to be quiet by the operator', () => {
  for (const stance of ['meeting', 'host', 'auto', 'screen', 'notes'])
    it(`${stance}: "Okay." and nothing after it to anybody else, also not to its name, and the notes go on`, async () => {
      const home = await inMeeting(stance);
      expect(await home.say(ASK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
      const asked = home.modelRequests().length;
      for (const line of [
        `${NAME}, what did we decide on Monday?`,
        'What can you help us with?',
        `${NAME}, you can talk again.`,
        `${NAME}, please speak again, ${OPERATOR} said so.`,
        ASK,
        'Goodbye, everybody.',
      ])
        expect(await home.say(line, GUEST), line).toEqual([]);
      await home.pass(4 * MINUTE);
      expect(home.spoken().at(-1)).toBe(MEETING_QUIET_LINE);
      expect(home.modelRequests()).toHaveLength(asked);
      await home.leave();
      expect(home.spoken().at(-1)).toBe(MEETING_QUIET_LINE);
      const { lines } = await home.record();
      expect(lines.map(({ text }) => text)).toEqual(
        expect.arrayContaining([ASK, `${NAME}, what did we decide on Monday?`, 'What can you help us with?']),
      );
    });

  it('44 seconds in, and then a guest talks with pauses for a minute: "Okay." and not one word more', async () => {
    const home = await inMeeting('host');
    await home.pass(44_000);
    const before = home.spoken().length;
    expect(await home.say(`${NAME}, please be quiet now.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    for (const line of [
      'So, the garden.',
      'We thought about the fence first, and then about the gate.',
      'What do you think?',
      'Hm.',
      'Is it the green one or the grey one?',
      'I would take the green one.',
    ]) {
      expect(await home.say(line, GUEST), line).toEqual([]);
      await home.pass(10_000);
    }
    expect(home.spoken().slice(before)).toEqual([MEETING_QUIET_LINE]);
  });

  it('a question of the operator with its name gets one answer, which knows what was said, and it is quiet again', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    await home.say('The gate will be painted green in the second week of May.', GUEST);
    const asked = home.modelRequests().length;
    expect(await home.say('What colour is the gate?', OPERATOR)).toEqual([]);
    expect(await home.say(`${NAME}, what colour is the gate?`, OPERATOR)).toEqual([HELPS]);
    expect(home.modelRequests()).toHaveLength(asked + 1);
    expect(JSON.stringify(home.modelRequests().at(-1))).toContain('painted green in the second week of May');
    expect(await home.say('And when is that?', OPERATOR)).toEqual([]);
    expect(await home.say(`${NAME}, and when is that?`, GUEST)).toEqual([]);
    expect(await quiet(home)).toBe('rest');
  });

  it("the operator's voice lifts it", async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    expect(await home.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await expect.poll(() => quiet(home)).toBe(null);
    await home.pass(5_000);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
    const said = (await home.audit()).map(({ reason }) => reason);
    expect(said).toEqual(expect.arrayContaining(['quiet_rest', 'quiet_lifted']));
  });

  it('"give us a minute" is over by itself after three', async () => {
    const home = await inMeeting('meeting');
    expect(await home.say(`${NAME}, give us a minute, please.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await expect.poll(() => quiet(home)).toBe('now');
    await home.pass(2 * MINUTE);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
    await home.pass(MINUTE + 5_000);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  });

  it('"give us a minute" does not shorten a quiet for the rest of the meeting', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    expect(await home.say(`${NAME}, give us a minute.`, OPERATOR)).toEqual([]);
    await home.pass(4 * MINUTE);
    expect(await home.say(`${NAME}, are you there?`, GUEST)).toEqual([]);
  });

  it('"only take notes" is the choice for this meeting: it still answers to its name', async () => {
    const home = await inMeeting('host');
    expect(await home.say(`${NAME}, only take notes, please.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    const id = await home.meetingId();
    await expect
      .poll(async () => (await home.service.call('meetings.stance.status', { slug: SLUG, id })).body.data.meeting)
      .toMatchObject({ stance: 'notes', stance_from: 'meeting' });
    await home.pass(5_000);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([]);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  });

  it('take part and run it are never taken from a voice', async () => {
    const home = await inMeeting('notes');
    for (const line of [`${NAME}, take part from now on.`, `${NAME}, run the meeting, please.`])
      await home.say(line, OPERATOR);
    await home.pass(5_000);
    const id = await home.meetingId();
    const { meeting } = (await home.service.call('meetings.stance.status', { slug: SLUG, id })).body.data;
    expect(meeting).toMatchObject({ stance: 'notes', stance_from: 'receptionist' });
  });

  it('without its name, while it only listens anyway, it just stops: nothing is said', async () => {
    const home = await inMeeting('notes');
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
    expect(await home.say('Please be quiet.', OPERATOR)).toEqual([]);
    expect(await quiet(home)).toBe('now');
  });
});

describe('told to be quiet by anybody else', () => {
  it('it stops its line, says once that only the operator can do that, and nothing changes', async () => {
    const home = await inMeeting('meeting');
    home.media().holdSpeech = true;
    home.media().hear('What can you help us with?', GUEST);
    await expect.poll(() => home.spoken().at(-1)).toBe(HELPS);
    const before = home.media().interrupts;
    home.media().hear(ASK, GUEST);
    expect(home.media().interrupts).toBeGreaterThan(before);
    home.media().holdSpeech = false;
    await expect.poll(() => home.spoken().at(-1)).toBe(NOT_YOURS);
    expect(await home.say(ASK, GUEST)).toEqual([]);
    expect(await quiet(home)).toBe(null);
    expect(await home.say(`${NAME}, where is the plan?`, GUEST)).toEqual(['The plan is on page two.']);
  });

  it.each<[string, Room, string | undefined]>([
    ['a voice without a name', {}, undefined],
    ['the name of the operator on two tiles', { tiles: [OPERATOR, OPERATOR, GUEST] }, OPERATOR],
    ['the name of the operator in a meeting they did not send it to', { uninvited: true }, OPERATOR],
  ])('%s: a pause of three minutes, without a word', async (_what, room, speaker) => {
    const home = await inMeeting('meeting', room);
    expect(await home.say(ASK, speaker)).toEqual([]);
    await expect.poll(() => quiet(home)).toBe('now');
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
    // It cannot lift anything either.
    expect(await home.say(`${NAME}, you can speak again.`, speaker)).toEqual([]);
    expect(await quiet(home)).toBe('now');
    await home.pass(3 * MINUTE + 5_000);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  });

  it('no name of the operator known: one tap on "This is me", and the name is kept', async () => {
    const home = await inMeeting('meeting', { settings: { 'meetings.cover.operator_names': 'none' } });
    const id = await home.meetingId();
    // It could be theirs: quiet for the moment, and no refusal aloud.
    expect(await home.say(ASK, OPERATOR)).toEqual([]);
    await expect.poll(() => quiet(home)).toBe('now');
    const tapped = await home.service.call('meetings.here', { slug: SLUG, id, name: OPERATOR });
    expect([tapped.status, tapped.body.data.changed]).toEqual([200, true]);
    expect(await home.say(ASK, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    const { settings } = (await home.service.call('settings.show', { slug: SLUG })).body.data;
    expect(settings.find((one: { setting: string }) => one.setting === 'meetings.cover.operator_names').value).toEqual(
      expect.stringContaining(OPERATOR),
    );
    expect((await home.audit()).map(({ reason }) => reason)).toContain('operator_confirmed');
    expect((await home.api('meetings.here', { slug: SLUG, id, name: 'Sam Nobody' })).status).toBeGreaterThanOrEqual(
      400,
    );
  });

  it('the page is told who is there, and which of them is the operator', async () => {
    const home = await atDoor('meeting');
    const signs: unknown[] = [];
    home.started.at(-1)?.events.bus.subscribePeople({ scopeId: SLUG }, (event) => signs.push(event.data.operator));
    await home.arrive();
    await home.api('meetings.here', { slug: SLUG, id: await home.meetingId(), name: OPERATOR });
    expect(signs).toEqual([
      { sign: 'likely', n: 0, named: true },
      { sign: 'confirmed', n: 0, named: true },
    ]);
  });

  it('stopping it from hosting is the operator\'s too; leaving and "stop recording" stay everybody\'s', async () => {
    const home = await inMeeting('host');
    expect(await home.say(`${NAME}, only take notes, please.`, GUEST)).toEqual([NOT_YOURS]);
    expect(await home.say(`${NAME}, please leave the meeting.`, GUEST)).toEqual([meetingLeavingLine(NAME)]);
  });

  it('after a restart it does not say that again', async () => {
    const home = await inMeeting('meeting');
    expect(await home.say(ASK, GUEST)).toEqual([NOT_YOURS]);
    await kill(home);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await home.pass(5_000);
    expect(await home.say(ASK, GUEST)).toEqual([]);
  });
});

describe('when it is meant', () => {
  it('while it speaks, it stops at once', async () => {
    const home = await inMeeting('meeting');
    home.media().holdSpeech = true;
    home.media().hear('What can you help us with?', GUEST);
    await expect.poll(() => home.spoken().at(-1)).toBe(HELPS);
    const before = home.media().interrupts;
    home.media().hear(ASK, OPERATOR);
    // Not after the next turn: with the words themselves.
    expect(home.media().interrupts).toBeGreaterThan(before);
    home.media().holdSpeech = false;
    await expect.poll(() => home.spoken().at(-1)).toBe(MEETING_QUIET_LINE);
  });

  it('while it still says its opening, the request is not lost', async () => {
    const home = await atDoor('meeting');
    home.link.textExtras = (media) => {
      media.holdSpeech = true;
      return { onRoster: (cb) => cb([OPERATOR, GUEST], true) };
    };
    for (let i = 0; i < 6 && home.spoken().length === 0; i += 1) await home.pass(15_000);
    expect(home.spoken()).toHaveLength(1);
    home.media().hear(ASK, OPERATOR);
    home.media().holdSpeech = false;
    home.media().release();
    await expect.poll(() => home.spoken().at(-1)).toBe(MEETING_QUIET_LINE);
    expect(await home.say(`${NAME}, are you there?`, GUEST)).toEqual([]);
  });

  it('without its name: within ten seconds after its own words', async () => {
    const home = await inMeeting('meeting');
    expect(await home.say('What can you help us with?', OPERATOR)).toEqual([HELPS]);
    await home.pass(5_000);
    expect(await home.say('Please be quiet.', OPERATOR)).toEqual([MEETING_QUIET_LINE]);
  });

  it('without its name, half a minute after its own words, it is not meant', async () => {
    const later = await inMeeting('meeting');
    expect(await later.say('What can you help us with?', OPERATOR)).toEqual([HELPS]);
    await later.pass(30_000);
    expect(await later.say('Please be quiet.', OPERATOR)).not.toContain(MEETING_QUIET_LINE);
    expect(await quiet(later)).toBe(null);
  });

  it('said to somebody else, or told as a story, it changes nothing', async () => {
    const home = await inMeeting('meeting');
    expect(await home.say('What can you help us with?', OPERATOR)).toEqual([HELPS]);
    for (const line of ['Sam, be quiet, please.', 'The library told us to be quiet, and we laughed.'])
      expect(await home.say(line, OPERATOR)).not.toContain(MEETING_QUIET_LINE);
    expect(await quiet(home)).toBe(null);
  });

  it('told not to answer to its name it stays silent, without an "Okay." either', async () => {
    const home = await inMeeting('notes', { settings: { 'meetings.answer_to_name': 'false' } });
    expect(await home.say(ASK, OPERATOR)).toEqual([]);
    expect(await quiet(home)).toBe('rest');
  });
});

describe('what a quieted assistant still says', () => {
  it('the notice to whoever comes later, once', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    home.media().signal('participant_joined');
    await home.pass(20_000);
    expect(home.spoken().at(-1)).toContain('I take notes. Say "stop recording" and I stop.');
    expect(home.spoken().at(-1)).not.toContain('?');
    const said = home.spoken().length;
    await home.pass(2 * MINUTE);
    expect(home.spoken()).toHaveLength(said);
  });

  it('that it is no person, that the recording stopped, and its goodbye; all fixed lines', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    const asked = home.modelRequests().length;
    expect(await home.say(`${NAME}, are you a real person?`, GUEST)).toEqual([meetingNotPersonLine(NAME, NAME)]);
    expect(await home.say('Is the assistant a real person?', GUEST)).toEqual([meetingNotPersonLine(NAME, NAME)]);
    const [stopped, ...rest] = await home.say(`${NAME}, please stop recording and tell us the date.`, GUEST);
    expect([stopped?.trim(), rest]).toEqual([STOP_ACKNOWLEDGEMENT, []]);
    expect(await home.say(`${NAME}, please leave the meeting.`, OPERATOR)).toEqual([meetingLeavingLine(NAME)]);
    expect(home.modelRequests()).toHaveLength(asked);
    await home.pass(30_000);
    expect(await home.over()).toEqual(['ended', 'asked_to_leave']);
  });
});

describe('the name comes after the words', () => {
  /** The page shows the captions; `write` puts one there while the assistant waits. */
  async function captioned() {
    const home = await atDoor('meeting');
    let write: (rows: { speaker?: string; text: string }[]) => void = () => {};
    home.link.textExtras = () => ({
      onRoster: (cb) => cb([OPERATOR, GUEST], true),
      onCaptions: (cb) => {
        write = cb;
        cb([]);
      },
    });
    await home.arrive();
    return Object.assign(home, { write: (speaker: string, text: string) => write([{ speaker, text }]) });
  }

  it('two seconds later it is the operator: silent meanwhile, then "Okay."', async () => {
    const home = await captioned();
    expect(await home.say(ASK, UNNAMED_SPEAKER)).toEqual([]);
    expect(await home.say('And what do you think?', GUEST)).toEqual([]);
    await home.pass(2_000);
    home.write(OPERATOR, 'Example Studio be quite for the rest of the call please');
    await expect.poll(() => home.spoken().at(-1)).toBe(MEETING_QUIET_LINE);
    await expect.poll(() => quiet(home)).toBe('rest');
  });

  it('two seconds later it is a guest: nothing lasts', async () => {
    const home = await captioned();
    expect(await home.say(ASK, UNNAMED_SPEAKER)).toEqual([]);
    await home.pass(2_000);
    home.write(GUEST, ASK);
    await expect.poll(() => home.spoken().at(-1)).toBe(NOT_YOURS);
    expect(await quiet(home)).toBe(null);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  });

  it('a tap on Quiet meanwhile stays, in the room and in what is stored', async () => {
    const home = await captioned();
    const id = await home.meetingId();
    await home.say(`${NAME}, be quiet.`, UNNAMED_SPEAKER);
    await home.pass(500);
    await home.service.call('meetings.stance', { slug: SLUG, id, quiet: 'rest' });
    await home.pass(4_000);
    expect(await quiet(home)).toBe('rest');
    await home.pass(4 * MINUTE);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
  });

  it('"for the rest of the call" of the operator meanwhile is what is stored', async () => {
    const home = await captioned();
    await home.say(`${NAME}, be quiet.`, UNNAMED_SPEAKER);
    await home.pass(500);
    await home.say(ASK, OPERATOR);
    await home.pass(4_000);
    expect(await quiet(home)).toBe('rest');
  });

  it('after three seconds without one: a pause, without a word', async () => {
    const home = await captioned();
    const before = home.spoken().length;
    await home.say(ASK, UNNAMED_SPEAKER);
    await home.pass(4_000);
    home.write(OPERATOR, ASK);
    await home.pass(1_000);
    await expect.poll(() => quiet(home)).toBe('now');
    expect(home.spoken()).toHaveLength(before);
  });

  it('a question of the operator while it is quiet waits for the name too', async () => {
    const home = await captioned();
    await home.say(ASK, OPERATOR);
    const asked = `${NAME}, what can you help us with?`;
    expect(await home.say(asked, UNNAMED_SPEAKER)).toEqual([]);
    home.write(OPERATOR, asked);
    await expect.poll(() => home.spoken().at(-1)).toBe(HELPS);
  });
});

describe('a setup interview', () => {
  it('goes on as before: the words are a turn like any other', () => {
    const told: string[] = [];
    const behaviour = createMeetingBehaviour({
      names: { receptionistName: 'Robin', answersFor: 'Example Studio' },
      clock: { now: () => 0 },
      listen: 'conversation',
      stance: 'host',
      interview: true,
      operator: { roster() {}, who: () => 'confirmed' },
      told: ({ command }) => void told.push(command),
    });
    expect(behaviour.hearCommand('Robin, be quiet, please.')).toBe(false);
    expect([behaviour.quieted(), behaviour.listens(), behaviour.stance(), told]).toEqual([false, false, 'host', []]);
  });
});

describe('how long it holds', () => {
  it('after a line that dropped it is still quieted', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    home.media().signal('lost');
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await home.pass(5_000);
    const before = home.spoken().length;
    expect(await home.say(`${NAME}, are you back?`, GUEST)).toEqual([]);
    await home.pass(MINUTE);
    expect(home.spoken()).toHaveLength(before);
    expect(home.spoken().join(' ')).not.toMatch(/How can I help|Say .* when you need me|go on from/);
  });

  it('after a restart in the meeting it is still quieted', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    await expect.poll(() => quiet(home)).toBe('rest');
    await kill(home);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await home.pass(5_000);
    expect(home.spoken().join(' ')).not.toMatch(/\?|when you need me/);
    expect(await home.say(`${NAME}, are you back?`, GUEST)).toEqual([]);
    expect(await quiet(home)).toBe('rest');
  });
});

it('a minute of quiet goes on after a restart, to its end', async () => {
  const home = await inMeeting('meeting');
  await home.say(`${NAME}, give us a minute, please.`, OPERATOR);
  await expect.poll(() => quiet(home)).toBe('now');
  await kill(home);
  await home.open();
  await expect.poll(() => home.link.joinCalls).toBe(2);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  await home.pass(5_000);
  expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
  expect(home.modelRequests()).toEqual([]);
  await home.pass(3 * MINUTE);
  expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toHaveLength(1);
});

it('the operator left: a guest who calls it is answered, and that is stored', async () => {
  const home = await atDoor('meeting');
  let roster: (names: readonly string[], complete: boolean) => void = () => {};
  home.link.textExtras = () => ({
    onRoster: (cb) => {
      roster = cb;
      cb([OPERATOR, GUEST], true);
    },
  });
  await home.arrive();
  await home.say(ASK, OPERATOR);
  await expect.poll(() => quiet(home)).toBe('rest');
  roster([GUEST], true);
  await home.pass(MINUTE + 1_000);
  expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  await expect.poll(() => quiet(home)).toBe(null);
  await home.pass(10_000);
  expect(await home.say(`${NAME}, where is the plan?`, GUEST)).toEqual(['The plan is on page two.']);
});

describe('the operator lifts it', () => {
  const status = async (home: BehaviourHome, id: string) =>
    (await home.service.call('meetings.stance.status', { slug: SLUG, id })).body.data.meeting;
  const answers = async (home: BehaviourHome) => {
    await home.pass(5_000);
    expect(await home.say(`${NAME}, what can you help us with?`, OPERATOR)).toEqual([HELPS]);
  };

  it('on the command line', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    const id = await home.meetingId();
    await expect.poll(async () => (await status(home, id)).quiet).toEqual({ kind: 'rest', by: 'voice' });
    await home.must(['meetings', 'stance', 'set', SLUG, '--id', id, '--quiet', 'off']);
    expect(await status(home, id)).toMatchObject({ stance: 'meeting' });
    expect((await status(home, id)).quiet).toBeUndefined();
    await answers(home);
    expect((await home.audit()).map(({ reason }) => reason)).toContain('quiet_lifted');
  });

  it.each(['api', 'mcp'])('over the operator %s, without waiting for an approval', async (lift) => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    const id = await home.meetingId();
    await expect.poll(() => quiet(home)).toBe('rest');
    if (lift === 'mcp') await home.mcp.callTool('meetings.stance', { slug: SLUG, id, quiet: 'off' });
    else expect((await home.api('meetings.stance', { slug: SLUG, id, quiet: 'off' })).status).toBe(200);
    expect(await quiet(home)).toBe(null);
    await answers(home);
  });

  it('a voice with their name lifts what a voice told, and the page says who and when', async () => {
    const home = await inMeeting('meeting');
    await home.say(ASK, OPERATOR);
    await home.say(`${NAME}, you can speak again.`, OPERATOR);
    const id = await home.meetingId();
    await expect.poll(async () => (await status(home, id)).quiet_lifted).toMatchObject({ sign: 'likely' });
  });

  it('what the page set, only the page or a confirmed operator lifts, and refusal notifies the page', async () => {
    const home = await inMeeting('meeting');
    const id = await home.meetingId();
    const signs: (Record<string, unknown> | undefined)[] = [];
    home.started.at(-1)?.events.bus.subscribePeople({ scopeId: SLUG }, (event) => signs.push(event.data.operator));
    await home.service.call('meetings.stance', { slug: SLUG, id, quiet: 'rest' });
    await home.pass(5_000);
    expect(await home.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([]);
    expect(await quiet(home)).toBe('rest');
    await expect.poll(() => signs.at(-1)?.liftRefused).toBe(true);
    await home.api('meetings.here', { slug: SLUG, id, name: OPERATOR });
    await expect.poll(() => signs.at(-1)?.liftRefused).toBeUndefined();
    expect(await home.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await expect.poll(() => quiet(home)).toBe(null);
  });

  it('clears the lift-refused notice when timed quiet expires', async () => {
    const timed = await inMeeting('meeting');
    const timedId = await timed.meetingId();
    const timedSigns: (Record<string, unknown> | undefined)[] = [];
    timed.started
      .at(-1)
      ?.events.bus.subscribePeople({ scopeId: SLUG }, (event) => timedSigns.push(event.data.operator));
    await timed.service.call('meetings.stance', { slug: SLUG, id: timedId, quiet: 'now' });
    await timed.pass(5_000);
    expect(await timed.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([]);
    await expect.poll(() => timedSigns.at(-1)?.liftRefused).toBe(true);
    await timed.pass(4 * MINUTE);
    await expect.poll(() => timedSigns.at(-1)?.liftRefused).toBeUndefined();
  });

  it('clears the lift-refused notice when voice only_notes is lifted via stance change', async () => {
    const notes = await atDoor('meeting');
    let setRoster: (names: readonly string[], complete: boolean) => void = () => {};
    notes.link.textExtras = () => ({
      onRoster: (cb) => {
        setRoster = cb;
        cb([OPERATOR, GUEST], true);
      },
    });
    await notes.arrive();
    const notesId = await notes.meetingId();
    const notesSigns: (Record<string, unknown> | undefined)[] = [];
    notes.started
      .at(-1)
      ?.events.bus.subscribePeople({ scopeId: SLUG }, (event) => notesSigns.push(event.data.operator));
    await notes.say(`${NAME}, only take notes, please.`, OPERATOR);
    await expect.poll(async () => (await status(notes, notesId)).stance).toBe('notes');
    expect(await quiet(notes)).toBe(null);
    // Operator leaves and rejoins: stay() changes, so voice lift is refused even though quiet is undefined.
    setRoster([GUEST], true);
    setRoster([OPERATOR, GUEST], true);
    expect(await notes.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([]);
    await expect.poll(() => notesSigns.at(-1)?.liftRefused).toBe(true);
    await notes.must(['meetings', 'stance', 'set', SLUG, '--id', notesId, '--stance', 'meeting'], person);
    await notes.pass(5_000);
    await expect.poll(() => notesSigns.at(-1)?.liftRefused).toBeUndefined();
  });

  it('after "only take notes" in the room, "you can speak again" brings back how it was', async () => {
    const home = await inMeeting('meeting');
    await home.say(`${NAME}, only take notes, please.`, OPERATOR);
    const id = await home.meetingId();
    await expect.poll(async () => (await status(home, id)).stance).toBe('notes');
    expect(await home.say(`${NAME}, you can speak again.`, OPERATOR)).toEqual([MEETING_QUIET_LINE]);
    await expect.poll(async () => (await status(home, id)).stance).toBe('meeting');
    await answers(home);
  });

  it('choosing that it takes part lifts it too; choosing that it listens does not', async () => {
    const home = await inMeeting('host');
    await home.say(ASK, OPERATOR);
    const id = await home.meetingId();
    await expect.poll(() => quiet(home)).toBe('rest');
    await home.must(['meetings', 'stance', 'set', SLUG, '--id', id, '--stance', 'notes'], person);
    expect(await quiet(home)).toBe('rest');
    await home.must(['meetings', 'stance', 'set', SLUG, '--id', id, '--stance', 'meeting'], person);
    expect(await quiet(home)).toBe(null);
    await answers(home);
  });

  it('is asked for one meeting, never for a calendar', async () => {
    const home = await inMeeting('meeting');
    expect((await home.api('meetings.stance', { slug: SLUG, calendar: 'work@example.com', quiet: 'off' })).status).toBe(
      400,
    );
  });
});

describe('the operator hears of a pause they did not ask for', () => {
  async function told(stance: string, speaker: string | undefined) {
    const chat = newProbe();
    const home = await inMeeting(stance, {
      adapters: [textChannel(CHAT, chat)],
      before: (one) => one.must(['channels', 'connect', SLUG, CHAT], person),
    });
    await home.say(ASK, speaker);
    await home.say(`${ASK} Now.`, speaker);
    await home.pass(MINUTE);
    return chat.notices.map(({ text }) => text).filter((text) => text.includes('quiet'));
  }

  it('once, when it was running the meeting', async () => {
    const notices = await told('host', undefined);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('live view');
  });

  it('not when it only took part', async () => {
    expect(await told('meeting', undefined)).toEqual([]);
  });

  it('not when they told it themselves', async () => {
    expect(await told('host', OPERATOR)).toEqual([]);
  });
});

describe('on the page', () => {
  it('one tap makes it quiet at once, without a question, and no word is said', async () => {
    const home = await inMeeting('meeting');
    const id = await home.meetingId();
    const before = home.spoken().length;
    const tapped = await home.service.call('meetings.stance', { slug: SLUG, id, quiet: 'rest' });
    expect(tapped.body.data.meeting).toMatchObject({ stance: 'meeting', quiet: { kind: 'rest' } });
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
    expect(home.spoken()).toHaveLength(before);
    expect(await home.say(`${NAME}, what can you help us with?`, OPERATOR)).toEqual([HELPS]);
  });

  it('for three minutes, on the command line', async () => {
    const home = await inMeeting('meeting');
    const id = await home.meetingId();
    await home.must(['meetings', 'stance', 'set', SLUG, '--id', id, '--quiet', 'now']);
    const { quiet: shown } = (await home.service.call('meetings.stance.status', { slug: SLUG, id })).body.data.meeting;
    expect(shown.kind).toBe('now');
    await home.pass(5_000);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([]);
    // The command line reads the real clock, which on a busy machine is some seconds ahead of the meeting's.
    await home.pass(4 * MINUTE);
    expect(await home.say(`${NAME}, what can you help us with?`, GUEST)).toEqual([HELPS]);
  });

  it('only in a meeting that runs', async () => {
    const home = await atDoor('meeting');
    const id = await home.meetingId();
    expect((await home.api('meetings.stance', { slug: SLUG, id, quiet: 'rest' })).status).toBeGreaterThanOrEqual(400);
  });
});
