// PANT-4301 over the whole service: which choice holds in a meeting, that "listen only" says not one word after its
// announcement, that a new choice holds while the meeting runs, and what the owner, the call and its notes say of a
// meeting in which nobody was heard. Scripted meetings on a clock of their own, invented names.
import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingHearingSample } from '../../src/contracts/meeting.js';
import { writeWaitingNotes } from '../../src/core/call-notes.js';
import { MEETING_AUDIO_REJOIN_LINE, meetingBackLine, meetingLeavingLine } from '../../src/meetings/behaviour/lines.js';
import { createMeetingNetworkingStore } from '../../src/meetings/networking/store.js';
import { fakeLlm, notesAnswer } from '../calls/support.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { person } from '../operations/meetings-home.js';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, type MeetingOptions, talk } from './behaviour-rig.js';
import { kill } from './kill.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});

const QUIET_LISTENER = { 'meetings.stance': 'notes', 'meetings.answer_to_name': 'false' };

async function inMeeting(opts: MeetingOptions = {}): Promise<BehaviourHome> {
  const home = await behaviourHome({
    decisions: [talk('Happy to help with that.'), talk('The plan is on page two.'), talk('It starts on Monday.')],
    ...opts,
  });
  open.push(home);
  await home.arrive();
  return home;
}

/** Chooses for a meeting or a calendar; what waits for a person is approved by one. */
async function chosen(home: CalendarHome, input: Record<string, unknown>) {
  const made = await home.api('meetings.stance', { slug: SLUG, ...input });
  const waits = made.body.data?.pending_approval?.id as string | undefined;
  if (waits === undefined) return { waited: false, error: made.body.error?.message as string | undefined };
  const error = await home.approvals.approve(waits, 'operator-example').then(
    (done) => (done.ok ? undefined : JSON.stringify(done)),
    (refused: Error) => refused.message,
  );
  return { waited: true, error };
}

describe('listen only, with "answers when spoken to by name" off (PANT-4301)', () => {
  it('announces itself once, and then says not one word', async () => {
    const home = await inMeeting({ settings: QUIET_LISTENER });
    expect(home.spoken()).toHaveLength(1);
    expect(home.spoken()[0]).toContain('I take notes.');
    const name = 'Example Studio';
    for (const line of [
      'Good morning, everybody.',
      `${name}, can you hear us?`,
      `${name}, what did we decide on Monday?`,
      `Hey ${name}, please say something.`,
      'Are you recording this?',
      `${name}, please summarise the call.`,
    ]) {
      expect(await home.say(line, 'Avery Example'), line).toEqual([]);
    }
    await home.pass(3 * MINUTE);
    expect(home.spoken()).toHaveLength(1);
    expect(home.modelRequests()).toEqual([]);
    // Asked to go, it goes, and says nothing to that either.
    await home.say(`${name}, please leave the meeting.`, 'Avery Example');
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('ended');
    expect(home.spoken()).toHaveLength(1);
    // It heard all of it.
    const { lines } = await home.record();
    expect(lines.map(({ text }) => text)).toContain(`${name}, what did we decide on Monday?`);
  });

  it('"stop recording" is obeyed without a word, and taken out by the operator it leaves without one', async () => {
    const home = await inMeeting({ settings: QUIET_LISTENER });
    await home.say('Please stop recording.', 'Avery Example');
    await home.say('This stays between us.', 'Avery Example');
    expect(home.spoken()).toHaveLength(1);
    await home.leave();
    expect(home.spoken()).toHaveLength(1);
    const { lines } = await home.record();
    expect(JSON.stringify(lines)).not.toContain('This stays between us.');
  });

  it('with the switch on it answers to its name, as before', async () => {
    const home = await inMeeting({ settings: { 'meetings.stance': 'notes' } });
    expect(await home.say('The proofs come back on Friday.', 'Avery Example')).toEqual([]);
    expect(await home.say('Example Studio, can you hear us?', 'Avery Example')).not.toEqual([]);
  });
});

describe('asked to leave, it leaves (PANT-4301)', () => {
  const GOODBYE = meetingLeavingLine('Example Studio');
  /** It is asked to leave and says goodbye. */
  async function goodbye() {
    const home = await inMeeting({ settings: { 'meetings.stance': 'meeting' } });
    await home.say('What can you help us with?', 'Avery Example');
    expect(await home.say('Example Studio, please leave the meeting.', 'Avery Example')).toEqual([GOODBYE]);
    return home;
  }
  const kept = async (home: BehaviourHome) => (await home.record()).lines.map(({ text }) => text);

  for (const answer_to_name of ['on', 'off', undefined] as const)
    it(`${answer_to_name === undefined ? 'with no other choice' : `also when it is told to only listen (by name: ${answer_to_name})`}, and what is said after its goodbye is not kept`, async () => {
      const home = await goodbye();
      if (answer_to_name !== undefined) {
        const id = await home.meetingId();
        const told = await home.service.call('meetings.stance', {
          slug: SLUG,
          id,
          stance: 'notes',
          // On is what it is already.
          ...(answer_to_name === 'off' ? { answer_to_name } : {}),
        });
        expect(told.body.data.changed).toBe(true);
      }
      // They go on talking: that holds it back for a few seconds at most.
      for (let i = 0; i < 30 && (await home.states())[0]?.[0] === 'in_meeting'; i += 1) {
        home.media().hear('This is private now.', 'Avery Example');
        await home.pass(1_000);
      }
      expect(await home.over()).toEqual(['ended', 'asked_to_leave']);
      expect(home.spoken().at(-1)).toBe(GOODBYE);
      expect(await kept(home)).toContain('Example Studio, please leave the meeting.');
      expect(JSON.stringify(await kept(home))).not.toContain('private');
      expect(home.link.joinCalls).toBe(1);
    });

  it('unless somebody says "wait": then it stays, and what is said is kept again', async () => {
    const home = await goodbye();
    home.media().hear('Wait, hold on.', 'Avery Example');
    await home.quiet();
    await home.pass(30_000);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
    await home.say('One more thing about the plan.', 'Avery Example');
    await home.leave();
    expect(await kept(home)).toEqual(expect.arrayContaining(['Wait, hold on.', 'One more thing about the plan.']));
  });

  it('when the line drops right after its goodbye, it does not come back', async () => {
    const home = await goodbye();
    home.media().signal('lost');
    expect(await home.over()).toEqual(['ended', 'asked_to_leave']);
    await home.pass(MINUTE);
    expect(home.link.joinCalls).toBe(1);
  });

  it('killed right after its goodbye, it does not come back', async () => {
    const home = await goodbye();
    await home.pass(1_000);
    await kill(home);
    await home.open();
    await home.pass(MINUTE);
    expect(home.link.joinCalls).toBe(1);
    expect((await home.states())[0]?.[0]).toBe('failed');
  });

  it('somebody who comes in after its goodbye hears no notice, which would hold it back', async () => {
    const home = await goodbye();
    for (let i = 0; i < 30 && (await home.states())[0]?.[0] === 'in_meeting'; i += 1) {
      home.media().signal('participant_joined');
      await home.pass(1_000);
    }
    expect(await home.over()).toEqual(['ended', 'asked_to_leave']);
    expect(home.spoken().at(-1)).toBe(GOODBYE);
  });
});

describe('the choice of one meeting (PANT-4301)', () => {
  it('holds while it runs: quieter at once, and speaking again only after a yes', async () => {
    const home = await inMeeting({ settings: { 'meetings.stance': 'meeting' } });
    expect(await home.say('What can you help us with?', 'Avery Example')).toEqual(['Happy to help with that.']);

    // Only quieter: no question first.
    const id = await home.meetingId();
    const quiet = await home.service.call('meetings.stance', {
      slug: SLUG,
      id,
      stance: 'notes',
      answer_to_name: 'off',
    });
    expect(quiet.body.data).toEqual({
      changed: true,
      meeting: {
        id,
        stance: 'notes',
        stance_from: 'meeting',
        answer_to_name: false,
        answer_to_name_from: 'meeting',
      },
    });
    await home.pass(5_000);
    expect(await home.say('And what else can you do, Example Studio?', 'Avery Example')).toEqual([]);

    expect(await chosen(home, { id, stance: 'meeting' })).toEqual({ waited: true, error: undefined });
    await home.pass(5_000);
    expect(await home.say('Could you help us once more?', 'Avery Example')).toEqual(['The plan is on page two.']);
    expect((await home.audit()).map(({ reason }) => reason)).toEqual(
      expect.arrayContaining(['stance_notes', 'answers_name_off', 'stance_meeting']),
    );
  });

  it('changed to taking part after seventy minutes of listening, it stays', async () => {
    const home = await inMeeting({ settings: { 'meetings.stance': 'notes' } });
    home.media().people(2);
    for (let i = 0; i < 7; i += 1) await home.pass(10 * MINUTE);
    const id = await home.meetingId();
    expect(await chosen(home, { id, stance: 'meeting' })).toEqual({ waited: true, error: undefined });
    await home.pass(MINUTE);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
    expect(await home.say('Could you help us with this?', 'Avery Example')).toEqual(['Happy to help with that.']);
    await home.pass(20 * MINUTE);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
  }, 60_000);

  it('that it has listened here is known after a restart too: it stays', async () => {
    const home = await inMeeting({ settings: { 'meetings.stance': 'notes' } });
    home.media().people(2);
    const id = await home.meetingId();
    expect(await chosen(home, { id, stance: 'meeting' })).toEqual({ waited: true, error: undefined });
    await home.pass(MINUTE);
    const listened = () =>
      home.withStore((_meetings, store) => store.get('select purpose, listened from meeting_runs'));
    expect(await listened()).toEqual({ purpose: 'conversation', listened: 1 });
    await kill(home);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    expect(await listened()).toEqual({ purpose: 'conversation', listened: 1 });
    home.media().people(2);
    for (let i = 0; i < 7; i += 1) await home.pass(10 * MINUTE);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');
  }, 60_000);

  for (const stance of ['notes', 'meeting'] as const)
    it(`${stance}: asked for introductions in the chat, it ${stance === 'notes' ? 'asks the owner first' : 'posts its own'}`, async () => {
      const home = await behaviourHome({
        settings: {
          'meetings.stance': stance,
          'meetings.networking.intro_text': 'Hi all, I run a small example studio.',
          'meetings.networking.intro_post': 'auto',
        },
      });
      open.push(home);
      const posted: string[] = [];
      home.link.textExtras = () => ({ sendChat: async (line) => void posted.push(line) });
      await home.arrive();
      const id = await home.meetingId();
      await home.withStore((_meetings, store) =>
        createMeetingNetworkingStore(store, home.clock.now).setMode(id, 'networking'),
      );
      await home.say("Let's go around and introduce ourselves.", 'Avery Example');
      const rooms = () => home.withStore((_meetings, store) => createMeetingNetworkingStore(store).rooms(id));
      await expect
        .poll(async () => (await rooms()).map(({ outcome }) => outcome))
        .toEqual([stance === 'notes' ? 'asked' : 'posted']);
      expect(posted).toEqual(stance === 'notes' ? [] : ['Hi all, I run a small example studio.']);
    });

  for (const listens of [false, true])
    it(`${listens ? 'told to only listen, it does not start' : 'left alone, it starts'} to cover for the owner`, async () => {
      const home = await behaviourHome({
        settings: {
          'meetings.stance': 'meeting',
          'meetings.cover.mode': 'cover',
          'meetings.cover.operator_names': 'Sam',
        },
      });
      open.push(home);
      home.link.textExtras = () => ({ onRoster: (cb) => cb(['Riley', 'Alex'], true) });
      await home.arrive();
      home.media().people(2);
      if (listens) {
        const id = await home.meetingId();
        await home.service.call('meetings.stance', { slug: SLUG, id, stance: 'notes' });
        await home.pass(5_000);
      }
      const before = home.spoken().length;
      await home.pass(12 * MINUTE);
      const since = home.spoken().slice(before).join(' ');
      if (listens) expect(since).toBe('');
      else expect(since).toContain('running late');
    }, 60_000);

  it('screening is chosen before the meeting, not in it, and nothing is chosen for one that is over', async () => {
    const home = await inMeeting({ settings: { 'meetings.stance': 'meeting' } });
    const id = await home.meetingId();
    expect((await chosen(home, { id, stance: 'screen' })).error).toContain('before the meeting');
    await home.leave();
    expect((await chosen(home, { id, stance: 'notes' })).error).toContain('coming or running');
  });

  it('wins over its calendar’s, and that over the receptionist’s own', async () => {
    const home = await calendarHome();
    open.push(home);
    // Otherwise "decide for me" listens in a meeting of the operator's own calendar (PANT-4525, with-operator.test.ts).
    await home.set('meetings.with_operator', 'take_part');
    await home.set('meetings.stance', 'host');
    const service = await home.open();
    home.calendar.events = [invite(home.in(60))];
    await home.pass(MINUTE);
    await service.call('meetings.sync', { slug: SLUG });
    const id = await home.withStore(async (meetings) => (await meetings.list(1))[0]?.id ?? '');
    const status = async () => {
      const { stance, stance_from } = (await service.call('meetings.stance.status', { slug: SLUG, id })).body.data
        .meeting;
      return [stance, stance_from];
    };
    expect(await status()).toEqual(['host', 'receptionist']);

    // It was read from the owner's work calendar, to take notes in it.
    await home.withStore((_meetings, store) =>
      store.run('insert into meeting_notes_for (meeting_id, calendar, claims, updated_at) values (?, ?, ?, ?)', [
        id,
        'work@example.com',
        '[]',
        new Date(home.clock.now()).toISOString(),
      ]),
    );
    expect(await status()).toEqual(['notes', 'notes']);
    const calendar = { calendar: 'work@example.com' };
    await chosen(home, { ...calendar, stance: 'meeting' });
    expect(await status()).toEqual(['meeting', 'calendar']);
    expect((await service.call('meetings.stance.status', { slug: SLUG, ...calendar })).body.data.meeting).toMatchObject(
      {
        stance: 'meeting',
        stance_from: 'calendar',
      },
    );
    await chosen(home, { id, stance: 'auto' });
    expect(await status()).toEqual(['auto', 'meeting']);
    await chosen(home, { id, stance: 'unset' });
    expect(await status()).toEqual(['meeting', 'calendar']);
    await chosen(home, { ...calendar, stance: 'unset' });
    expect(await status()).toEqual(['notes', 'notes']);
    // The audit names no calendar: its id is often an address.
    expect(JSON.stringify(await home.audit())).not.toContain('work@example.com');
  });

  it('is one operation on the command line, the API and MCP; what lets it speak waits for a person', async () => {
    const home = await calendarHome();
    open.push(home);
    const id = await home.hold();
    const read = async () =>
      JSON.parse((await home.must(['meetings', 'stance', 'status', SLUG, '--id', id, '--json'])).out).meeting;
    await home.must(['meetings', 'stance', 'set', SLUG, '--id', id, '--stance', 'host'], person);
    expect(await read()).toMatchObject({ stance: 'host', stance_from: 'meeting' });

    const viaApi = await home.api('meetings.stance', { slug: SLUG, id, stance: 'meeting' });
    expect(viaApi.body.data.pending_approval.id).toEqual(expect.any(String));
    const viaMcp = await home.mcp.callTool('meetings.stance', { slug: SLUG, id, answer_to_name: 'on' });
    expect(viaMcp.content[0]?.text).toContain('pending_approval');
    expect(await read()).toMatchObject({ stance: 'host' });

    const quieter = await home.mcp.callTool('meetings.stance', { slug: SLUG, id, stance: 'notes' });
    expect(quieter.isError).toBeFalsy();
    expect((await home.api('meetings.stance.status', { slug: SLUG, id })).body.data.meeting).toMatchObject({
      stance: 'notes',
    });
    for (const wrong of [{ stance: 'notes' }, { id, calendar: 'work@example.com', stance: 'notes' }, { id }]) {
      expect((await home.api('meetings.stance', { slug: SLUG, ...wrong })).status).toBe(400);
    }
  });
});

const HEARS: MeetingHearingSample = { captionsOn: true, othersSpeaking: false, othersCaptioned: false };
const POPUP: MeetingHearingSample = { captionsOn: false, othersSpeaking: false, othersCaptioned: false };

/** A meeting whose way in shows what it hears, and a chat on which the owner is told. */
async function hearingMeeting(stance: string) {
  const chat = newProbe();
  const home = await calendarHome({ adapters: [textChannel(CHAT, chat)] });
  open.push(home);
  await home.must(['channels', 'connect', SLUG, CHAT], person);
  await home.set('meetings.stance', stance);
  let sample = HEARS;
  const looks: ((sample: MeetingHearingSample) => void)[] = [];
  home.link.textExtras = () => ({ onHearing: (cb) => void looks.push(cb) });
  const service = await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
  home.media().people(2);
  return {
    home,
    service,
    chat,
    shows(next: MeetingHearingSample) {
      sample = next;
    },
    async seconds(count: number) {
      for (let i = 0; i < count; i += 1) {
        home.clock.elapse(1_000);
        looks.at(-1)?.(sample);
        if (i % 5 === 4) await home.quiet();
      }
      await home.quiet();
    },
    spoken: () => home.link.media.flatMap((one) => (one as ReturnType<CalendarHome['media']>).spoken),
    gaps: () =>
      home.withStore((_meetings, store) =>
        store.all<{ from_ms: number; to_ms: number | null; why: string }>(
          'select from_ms, to_ms, why from call_gaps order by idx',
        ),
      ),
    async call() {
      const [one] = (await service.call('calls.list', { slug: SLUG })).body.data.calls;
      return (await service.call('calls.show', { slug: SLUG, id: one.id })).body;
    },
    /** What the owner was told about hearing; that it is not prepared for the meeting is another notice. */
    told: () => chat.notices.map(({ text }) => text).filter((text) => text.includes('hear anyone')),
    calls: async () => (await service.call('calls.list', { slug: SLUG })).body.data.calls.length as number,
  };
}

describe('hearing nobody, over the whole service (PANT-4301)', () => {
  it('only listening, with a pop-up over the captions: the owner is told once, and the gap is in the call', async () => {
    const m = await hearingMeeting('notes');
    m.home.media().hear('The example plan is ready.', 'Avery Example');
    await m.seconds(5);
    const before = m.spoken().length;
    m.shows(POPUP);
    await m.seconds(60);
    expect(m.told()).toHaveLength(1);
    const told = m.told()[0] ?? '';
    expect(told).toMatch(/I cannot hear anyone in .* since \d\d:\d\d\./);
    expect(told).toContain('Nothing is being recorded');
    expect(told).toContain('Please take notes yourself');
    m.shows(HEARS);
    await m.seconds(5);
    m.home.media().hear('Back to the example plan.', 'Avery Example');
    await m.seconds(20);
    expect(m.spoken()).toHaveLength(before);
    expect(m.told()).toHaveLength(1);
    m.home.media().signal('ended');
    await expect.poll(async () => (await m.home.states())[0]?.[0]).toBe('ended');
    const [gap, ...more] = await m.gaps();
    expect(more).toEqual([]);
    expect(gap?.why).toBe('not_heard');
    expect((gap?.to_ms ?? 0) - (gap?.from_ms ?? 0)).toBeGreaterThanOrEqual(55_000);
    expect((await m.call()).data.call.gaps).toEqual([expect.objectContaining({ why: 'not_heard' })]);
    // And its notes say so, in times on the clock.
    const summary = await m.home.withStore(async (_meetings, store) => {
      const model = fakeLlm(notesAnswer({ summary: 'The example plan was discussed.', topics: [], actions: [] }));
      await writeWaitingNotes(store, { model: async () => model, signal: new AbortController().signal });
      const row = await store.get<{ result: string }>('select result from call_notes');
      return (JSON.parse(row?.result ?? '{}') as { summary?: string }).summary;
    });
    expect(summary).toMatch(/Nothing heard from \d\d:\d\d to \d\d:\d\d\./);
  });

  it('running it: one line, out and in again, one call, and it goes on where it was', async () => {
    const m = await hearingMeeting('host');
    m.home.media().hear('The example plan is ready.', 'Avery Example');
    await m.seconds(5);
    m.shows(POPUP);
    // Not before `meetings.deaf_notice_seconds`, 90 by default.
    await m.seconds(85);
    expect(m.spoken()).not.toContain(MEETING_AUDIO_REJOIN_LINE);
    await m.seconds(10);
    expect(m.spoken()).toContain(MEETING_AUDIO_REJOIN_LINE);
    await expect.poll(() => m.home.link.joinCalls).toBe(2);
    m.shows(HEARS);
    await expect.poll(async () => (await m.home.states())[0]?.[0]).toBe('in_meeting');
    await m.seconds(5);
    expect(m.home.media().spoken[0]).toBe(meetingBackLine());
    // Two others are there: it is asked by its name (PANT-4527).
    m.home.media().hear('Example Studio, let us go on.', 'Avery Example');
    await m.seconds(10);
    // What was said before it left is before the model again.
    expect(JSON.stringify(m.home.asked.at(-1)?.input)).toContain('The example plan is ready.');
    m.home.media().signal('ended');
    await expect.poll(async () => (await m.home.states())[0]?.[0]).toBe('ended');
    expect(await m.calls()).toBe(1);
    expect((await m.gaps()).map(({ why }) => why)).toContain('not_heard');
  });

  it('five quiet minutes: no notice and no line', async () => {
    const m = await hearingMeeting('notes');
    const before = m.spoken().length;
    await m.seconds(300);
    expect(m.told()).toEqual([]);
    expect(m.spoken()).toHaveLength(before);
    expect(m.home.link.joinCalls).toBe(1);
  });
});
