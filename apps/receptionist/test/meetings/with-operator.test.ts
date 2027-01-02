// PANT-4525 over the whole service: where the operator is in the meeting, or expected in it, the assistant only listens
// and answers to its name alone. Scripted meetings on a clock of their own, invented names.
import { afterEach, describe, expect, it } from 'vitest';
import { MEETING_ONLY_NOTES_LINE, meetingNotPersonLine } from '../../src/meetings/behaviour/lines.js';
import { noteOperatorAnswer } from '../../src/meetings/operator-there.js';
import { markSent } from '../../src/meetings/sent-for.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { person } from '../operations/meetings-home.js';
import { DESK, HOST } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, type MeetingOptions, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});

const NAME = 'Example Studio';
const OPERATOR = 'Avery Example';
const OPERATOR_ADDRESS = 'avery@example.com';
const GUEST = 'Riley Sample';
const HELPS = 'Happy to help with that.';

interface Room extends MeetingOptions {
  /** Whose names are on the tiles; changed later, the room is told by `enters`. */
  tiles?: readonly string[];
  /** The operator sent it from one of their own calendars. */
  sent?: true;
  /** Their answer to "Will you be there yourself?". */
  answer?: 'yes' | 'no';
}

async function atDoor({ tiles = [GUEST], sent, answer, ...opts }: Room = {}) {
  const home = await behaviourHome({
    decisions: [talk(HELPS), talk('The plan is on page two.'), talk('It starts on Monday.')],
    ...opts,
    // Where it is polite there: polite.test.ts.
    settings: { 'meetings.stance': 'meeting', 'meetings.with_operator': 'listen', ...opts.settings },
  });
  open.push(home);
  let tell: ((names: string[], complete: boolean) => void) | undefined;
  home.link.textExtras = () => ({
    onRoster: (cb) => {
      tell = cb;
      cb([...tiles], true);
    },
  });
  await expect.poll(() => home.meetingId()).not.toBe('');
  const id = await home.meetingId();
  await home.withStore(async (_meetings, store) => {
    if (sent) await markSent(store, id, 'calendar-1', home.clock.now());
    if (answer !== undefined) await noteOperatorAnswer(store, id, answer);
  });
  return Object.assign(home, {
    id,
    async enters(...names: string[]) {
      tell?.(names, true);
      await home.pass(5_000);
    },
    /** How it is there, as every surface says it. */
    async how() {
      const { stance, stance_from, operator } = (await home.service.call('meetings.stance.status', { slug: SLUG, id }))
        .body.data.meeting;
      return [stance, stance_from, operator];
    },
  });
}

async function inMeeting(room: Room = {}) {
  const home = await atDoor(room);
  await home.arrive();
  return home;
}

/** Guests talk, ask each other questions and pause, and it says nothing to that; only its name gets an answer. */
async function onlyListens(home: BehaviourHome) {
  const before = home.spoken().length;
  for (const line of ['So, the garden.', 'What do you think of the fence?', 'Is it the green one?', 'I like it.']) {
    expect(await home.say(line, GUEST), line).toEqual([]);
    await home.pass(15_000);
  }
  await home.pass(MINUTE);
  expect(home.spoken()).toHaveLength(before);
  expect((await home.say(`${NAME}, what did we say about the fence?`, GUEST)).length).toBe(1);
}

describe('the operator is expected', () => {
  it('sent for from one of their calendars, with no address of theirs known: it only listens', async () => {
    const home = await atDoor({ sent: true });
    expect(await home.how()).toEqual(['notes', 'operator', 'expected']);
    await home.arrive();
    await onlyListens(home);
  });

  it('their address is on the invitation', async () => {
    const home = await inMeeting({
      settings: { 'meetings.operator_address': OPERATOR_ADDRESS },
      invitation: { attendees: [{ address: DESK }, { address: OPERATOR_ADDRESS }] },
    });
    expect(await home.how()).toEqual(['notes', 'operator', 'expected']);
    await onlyListens(home);
  });

  it('declined: it takes part as before', async () => {
    const declined = await inMeeting({
      settings: { 'meetings.operator_address': OPERATOR_ADDRESS },
      invitation: { attendees: [{ address: DESK }, { address: OPERATOR_ADDRESS, declined: true }] },
    });
    expect(await declined.how()).toEqual(['meeting', 'receptionist', 'away']);
  });

  it('"I will not be there": it takes part as before', async () => {
    const said = await inMeeting({ sent: true, answer: 'no' });
    expect(await said.how()).toEqual(['meeting', 'receptionist', 'away']);
    expect(await said.say('What can you help us with?', GUEST)).toEqual([HELPS]);
  });

  it('no sign: as before', async () => {
    const home = await inMeeting();
    expect(await home.how()).toEqual(['meeting', 'receptionist', undefined]);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([HELPS]);
  });
});

describe('only listening, it answers its name and nothing after it', () => {
  it('asks nothing back, and the next turn without its name gets nothing', async () => {
    const home = await inMeeting({
      sent: true,
      decisions: [talk('The fence is green. Would you like more details?'), talk('What would you like to know?')],
    });
    expect(await home.say(`${NAME}, what colour is the fence?`, GUEST)).toEqual(['The fence is green.']);
    expect(await home.say('And the gate?', GUEST)).toEqual([]);
    expect(await home.say(`${NAME}, can you help us?`, GUEST)).toEqual([MEETING_ONLY_NOTES_LINE]);
  });

  it('does not read a name back', async () => {
    const home = await inMeeting({
      sent: true,
      decisions: [{ say: 'I wrote that down.', action: null, facts: { name: 'Riley Sample' } }],
    });
    expect(await home.say(`${NAME}, I am Riley Sample, please note that.`, GUEST)).toEqual(['I wrote that down.']);
  });

  it('says what it is when that is asked of it, in fixed words', async () => {
    const home = await inMeeting({ sent: true, tiles: [GUEST, 'Dana Sample'] });
    await home.say('So, the garden.', GUEST);
    await home.say('I like it.', 'Dana Sample');
    const asked = home.modelRequests().length;
    expect(await home.say(`${NAME}, are you a real person?`, GUEST)).toEqual([meetingNotPersonLine(NAME, NAME)]);
    expect(await home.say('Is the assistant a real person?', 'Dana Sample')).toEqual([
      meetingNotPersonLine(NAME, NAME),
    ]);
    expect(home.modelRequests()).toHaveLength(asked);
  });
});

describe('the operator is seen', () => {
  const named = { 'meetings.cover.operator_names': OPERATOR };

  it('somebody else’s meeting: from the moment they come in, and also after they left', async () => {
    const home = await inMeeting({ settings: named });
    expect(await home.say('What can you help us with?', GUEST)).toEqual([HELPS]);
    await home.enters(GUEST, OPERATOR);
    expect(await home.how()).toEqual(['notes', 'operator', 'seen']);
    expect(await home.say('And what else can you do?', GUEST)).toEqual([]);
    await home.enters(GUEST);
    expect(await home.how()).toEqual(['notes', 'operator', 'seen']);
  });

  it('two tiles with their name are no sign', async () => {
    const home = await inMeeting({ settings: named, tiles: [OPERATOR, OPERATOR] });
    expect(await home.how()).toEqual(['meeting', 'receptionist', undefined]);
  });

  it('"I am here" on the page, with cover off', async () => {
    const home = await inMeeting();
    const here = () => home.service.call('meetings.here', { slug: SLUG, id: home.id });
    expect((await here()).body.data).toMatchObject({ changed: true });
    expect((await here()).body.data).toMatchObject({ changed: false });
    expect(await home.how()).toEqual(['notes', 'operator', 'seen']);
    await home.pass(5_000);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([]);
  });

  it('a call of its own it runs until they are seen, also when it stands in their calendar', async () => {
    const home = await inMeeting({
      sent: true,
      settings: { ...named, 'meetings.stance': 'auto' },
      invitation: { organiser: { address: DESK } },
    });
    expect(await home.how()).toEqual(['auto', 'receptionist', 'expected']);
    await home.enters(GUEST, OPERATOR);
    expect(await home.how()).toEqual(['notes', 'operator', 'seen']);
  });
});

describe('what wins', () => {
  const chosen = async (home: BehaviourHome, input: Record<string, unknown>) => {
    const made = await home.api('meetings.stance', { slug: SLUG, ...input });
    const waits = made.body.data?.pending_approval?.id as string | undefined;
    if (waits !== undefined) await home.approvals.approve(waits, 'operator-example');
  };

  it('a choice for the meeting or its calendar; "decide" and the receptionist’s own do not', async () => {
    const home = await atDoor({ sent: true, settings: { 'meetings.stance': 'host' } });
    expect(await home.how()).toEqual(['notes', 'operator', 'expected']);
    await chosen(home, { calendar: 'calendar-1', stance: 'meeting' });
    expect(await home.how()).toEqual(['meeting', 'calendar', 'expected']);
    await chosen(home, { id: home.id, stance: 'host' });
    expect(await home.how()).toEqual(['host', 'meeting', 'expected']);
    await chosen(home, { id: home.id, stance: 'auto' });
    await chosen(home, { calendar: 'calendar-1', stance: 'auto' });
    expect(await home.how()).toEqual(['notes', 'operator', 'expected']);
  });

  it('meetings.with_operator take_part: as before', async () => {
    const home = await inMeeting({ sent: true, settings: { 'meetings.with_operator': 'take_part' } });
    expect(await home.how()).toEqual(['meeting', 'receptionist', 'expected']);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([HELPS]);
  });

  it('listening goes straight through as a setting; anything else waits for a yes', async () => {
    const home = await atDoor();
    const set = (value: string) => home.api('settings.set', { slug: SLUG, key: 'meetings.with_operator', value });
    expect((await set('listen')).body.data.pending_approval).toBeUndefined();
    expect((await set('take_part')).body.data.pending_approval).toBeDefined();
  });

  it('cover for me has its own rules about a late operator', async () => {
    const home = await atDoor({ sent: true, settings: { 'meetings.cover.mode': 'cover' } });
    expect(await home.how()).toEqual(['meeting', 'receptionist', 'expected']);
  });

  it('chosen while it runs, "take part" means without its name from then on', async () => {
    const home = await inMeeting({
      settings: { 'meetings.operator_address': OPERATOR_ADDRESS },
      invitation: { attendees: [{ address: DESK }, { address: HOST }, { address: OPERATOR_ADDRESS }] },
    });
    expect(await home.say('What can you help us with?', GUEST)).toEqual([]);
    await chosen(home, { id: home.id, stance: 'meeting' });
    await home.pass(5_000);
    expect(await home.say('What can you help us with?', GUEST)).toEqual([HELPS]);
  });
});

describe('expected, and not there', () => {
  async function told(room: Room) {
    const chat = newProbe();
    const home = await inMeeting({
      sent: true,
      adapters: [textChannel(CHAT, chat)],
      before: (one) => one.must(['channels', 'connect', SLUG, CHAT], person),
      ...room,
      settings: { 'meetings.cover.operator_names': OPERATOR, ...room.settings },
    });
    const spoken = home.spoken().length;
    home.media().people(1);
    for (let i = 0; i < 12; i += 1) await home.pass(MINUTE);
    expect(home.spoken()).toHaveLength(spoken);
    return chat.notices.map(({ text }) => text).filter((text) => text.includes('waiting for five minutes'));
  }

  it('five minutes after the first guest the operator gets one message, and nothing is said in the room', async () => {
    const notices = await told({});
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('live view');
  });

  it('not when they are there', async () => {
    expect(await told({ tiles: [GUEST, OPERATOR] })).toEqual([]);
  });

  it('not when a tile could be them', async () => {
    expect(await told({ tiles: [GUEST, 'Avery (phone)'] })).toEqual([]);
  });
});
