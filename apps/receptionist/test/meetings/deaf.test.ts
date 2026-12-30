// PANT-4301: what it does when it hears nobody. Listening or taking part it says nothing in the room and tells the
// owner once; running the meeting it says one line, leaves, comes back and goes on, twice at most. Silence is never
// taken for it. Scripted joiner, a fake clock, invented names.
import { describe, expect, it } from 'vitest';
import type {
  MeetingAudioMetric,
  MeetingHearingSample,
  MeetingRoomAllowChange,
  MeetingRoomSignal,
} from '../../src/contracts/meeting.js';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_AUDIO_GAVE_UP_START,
  MEETING_AUDIO_REJOIN_LINE,
  meetingBackLine,
} from '../../src/meetings/behaviour/lines.js';
import { HEARING_LOST_MS } from '../../src/meetings/hearing.js';
import type { DeafNews, MeetingRunnerDeps } from '../../src/meetings/runner.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { ANSWERS_FOR, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';

const OK: MeetingHearingSample = { captionsOn: true, othersSpeaking: false, othersCaptioned: false };
const POPUP: MeetingHearingSample = { captionsOn: false, othersSpeaking: false, othersCaptioned: false };
const UNHEARD: MeetingHearingSample = { captionsOn: true, othersSpeaking: true, othersCaptioned: false };

async function meeting(
  settings: Partial<BehaviourSettings> & { deafNoticeMs?: number },
  deps: Partial<MeetingRunnerDeps> = {},
  roomPicture = false,
) {
  const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
  const looks: ((sample: MeetingHearingSample) => void)[] = [];
  const rosters: ((names: readonly string[], complete: boolean) => void)[] = [];
  const asks: ((change: MeetingRoomAllowChange) => void)[] = [];
  let names: readonly string[] | undefined = ['Riley', 'Sam'];
  let report: (metric: MeetingAudioMetric) => void = () => {};
  const posted: string[] = [];
  const rooms: ((signal: MeetingRoomSignal) => void)[] = [];
  joiner.textExtras = () => ({
    onHearing: (cb) => void looks.push(cb),
    onRoom: (cb) => void rooms.push(cb),
    onRoster: (cb) => {
      rosters.push(cb);
      cb(names ?? [], names !== undefined);
    },
    listen: (_may, tell) => {
      report = tell;
    },
    ...(roomPicture
      ? { onRoomAllow: (cb) => void asks.push(cb), sendChat: async (line) => void posted.push(line) }
      : {}),
  });
  const clock = meetingClock();
  const news: DeafNews[] = [];
  const rig = meetingRig([{ id: joiner.id, joiner }], { clock, onDeaf: (one) => void news.push(one), ...deps });
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
    clock,
    listen: 'conversation',
    ...settings,
  });
  const run = createRun();
  function createRun() {
    return rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-deaf' },
      target: LINK_TARGET,
      behaviour,
    });
  }
  const media = () => joiner.media.at(-1) as ScriptedTextMedia;
  const spoken = () => joiner.media.flatMap((one) => (one as ScriptedTextMedia).spoken);
  const states = () => rig.events.map(({ data }) => data.state);
  let sample = OK;
  await expect.poll(states).toContain('in_meeting');
  await settle();
  return {
    joiner,
    rig,
    run,
    behaviour,
    news,
    media,
    spoken,
    states,
    clock,
    posted,
    /** It is moved to a breakout room. */
    async moves() {
      rooms.at(-1)?.({ kind: 'moving' });
      rooms.at(-1)?.({ kind: 'moved', room: 1 });
      await settle();
    },
    /** Who the page names from now on; undefined where a name is missing. */
    names(next: readonly string[] | undefined) {
      names = next;
      rosters.at(-1)?.(next ?? [], next !== undefined);
    },
    /** The recogniser found no word in the sound. */
    noWords: () => report({ fallback: 'no_utterance' }),
    allows: (name: string) => asks.at(-1)?.({ kind: 'allowed', by: 'voice', name, notAllowed: 0 }),
    /** What the way in shows from now on. */
    shows(next: MeetingHearingSample) {
      sample = next;
    },
    /** Seconds go by, with a look at the meeting in each. */
    async pass(seconds: number) {
      for (let i = 0; i < seconds; i += 1) {
        clock.elapse(1000);
        looks.at(-1)?.(sample);
        await settle(6);
      }
    },
    async end() {
      if (states().at(-1) !== 'left') await run.leave('operator');
    },
  };
}
const CERTAIN = HEARING_LOST_MS / 1000 + 1;

describe('it hears nobody while it listens or takes part (PANT-4301)', () => {
  for (const stance of ['notes', 'meeting'] as const) {
    it(`${stance}: not one word in the room, and one notice to the owner within a minute`, async () => {
      const m = await meeting({ stance }, { rejoinSeconds: 0 });
      m.behaviour.people(2);
      m.media().hear('Hello everyone.', 'Riley');
      await settle();
      const before = m.spoken().length;
      const since = m.clock.now();
      m.shows(POPUP);
      await m.pass(CERTAIN);
      // The live page says it at once.
      expect(m.states()).toContain('hearing_lost');
      await m.pass(40);
      expect(m.news).toHaveLength(1);
      expect(m.news[0]?.kind).toBe('cannot_hear');
      expect(Math.abs((m.news[0]?.since ?? 0) - since)).toBeLessThanOrEqual(1000);
      // The time-based line of before is not said either.
      await m.pass(240);
      expect(m.spoken()).toHaveLength(before);
      expect(m.news).toHaveLength(1);
      await m.end();
    }, 30_000);
  }

  it('it mends itself quietly in time: nobody is told anything', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.shows(POPUP);
    await m.pass(CERTAIN + 5);
    m.shows(OK);
    await m.pass(120);
    expect(m.states()).toContain('hearing_restored');
    expect(m.news).toEqual([]);
    expect(m.joiner.joinCalls).toBe(1);
    await m.end();
  });

  it('still gone after a minute it leaves and comes back once, without a word', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.behaviour.people(2);
    m.media().hear('Hello everyone.', 'Riley');
    await settle();
    const before = m.spoken().length;
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    expect(m.joiner.joinCalls).toBe(2);
    expect(m.states()).toContain('rejoining');
    // Still deaf there: it does not go in and out of somebody else's meeting.
    await m.pass(240);
    expect(m.joiner.joinCalls).toBe(2);
    expect(m.spoken()).toHaveLength(before);
    expect(m.news).toHaveLength(1);
    await m.end();
  }, 30_000);

  it('while the sound is still being kept it stays where it is', async () => {
    const m = await meeting({ stance: 'notes' }, { soundKept: () => true });
    m.shows(POPUP);
    await m.pass(CERTAIN + 120);
    expect(m.joiner.joinCalls).toBe(1);
    expect(m.news).toHaveLength(1);
    await m.end();
  });

  it('five minutes of silence are silence: no notice, no line, no rejoin', async () => {
    for (const stance of ['notes', 'meeting', 'host'] as const) {
      const m = await meeting({ stance }, { holdsQuiet: () => true });
      m.behaviour.people(2);
      m.media().hear('Hello everyone.', 'Riley');
      await settle();
      const before = m.spoken().length;
      await m.pass(301);
      expect(m.spoken()).toHaveLength(before);
      expect(m.news).toEqual([]);
      expect(m.joiner.joinCalls).toBe(1);
      expect(m.states()).not.toContain('hearing_lost');
      await m.end();
    }
  }, 60_000);
});

describe('it hears nobody while it runs the meeting (PANT-4301)', () => {
  it('says the line, rejoins once, says it is back, hears again and goes on', async () => {
    const m = await meeting({ stance: 'host' });
    m.media().hear('We start with the cover.', 'Riley');
    await settle();
    m.shows(UNHEARD);
    const before = m.spoken().length;
    await m.pass(CERTAIN + 17);
    expect(m.joiner.joinCalls).toBe(2);
    expect(m.spoken().slice(before)).toEqual([MEETING_AUDIO_REJOIN_LINE, meetingBackLine()]);
    m.shows(OK);
    m.media().hear('Welcome back, the cover is blue.', 'Riley');
    await settle();
    await m.pass(120);
    expect(m.joiner.joinCalls).toBe(2);
    expect(m.news).toEqual([]);
    expect(m.rig.fake.conversations).toHaveLength(2);
    expect(m.rig.fake.conversations[1]?.turns).toHaveLength(1);
    expect(m.rig.store.rows.map(({ state, reason }) => [state, reason])).toContainEqual(['joining', 'lost']);
    await m.end();
  });

  it('stays deaf: twice at most, then it says that it cannot go on and tells the owner', async () => {
    const m = await meeting({ stance: 'host' });
    m.shows(UNHEARD);
    const before = m.spoken().length;
    await m.pass(3 * (CERTAIN + 20));
    expect(await m.run.done).toMatchObject({ state: 'ended', reason: 'lost' });
    expect(m.joiner.joinCalls).toBe(3);
    const said = m.spoken().slice(before);
    expect(said.filter((line) => line === MEETING_AUDIO_REJOIN_LINE)).toHaveLength(2);
    expect(said.at(-1)).toContain(MEETING_AUDIO_GAVE_UP_START);
    expect(said.at(-1)).toContain(ANSWERS_FOR);
    expect(m.news.map(({ kind }) => kind)).toEqual(['gave_up']);
  }, 30_000);

  it('with `meetings.deaf_notice_seconds` 0 it says nothing, and the owner is told', async () => {
    const m = await meeting({ stance: 'host', deafNoticeMs: 0 }, { rejoinSeconds: 0 });
    const before = m.spoken().length;
    m.shows(UNHEARD);
    await m.pass(CERTAIN + 60);
    expect(m.spoken()).toHaveLength(before);
    expect(m.news.map(({ kind }) => kind)).toEqual(['cannot_hear']);
    await m.end();
  });

  it('waits at least `meetings.deaf_notice_seconds` before it says so, and says nothing when it hears again', async () => {
    const m = await meeting({ stance: 'host', deafNoticeMs: 90_000 });
    const before = m.spoken().length;
    m.shows(UNHEARD);
    await m.pass(88);
    expect(m.spoken()).toHaveLength(before);
    await m.pass(4);
    expect(m.spoken()[before]).toBe(MEETING_AUDIO_REJOIN_LINE);
    await m.end();

    const mended = await meeting({ stance: 'host', deafNoticeMs: 90_000 });
    const said = mended.spoken().length;
    mended.shows(UNHEARD);
    await mended.pass(80);
    mended.shows(OK);
    mended.media().hear('We go on.', 'Riley');
    await mended.pass(60);
    expect(mended.joiner.joinCalls).toBe(1);
    expect(mended.spoken().slice(said)).not.toContain(MEETING_AUDIO_REJOIN_LINE);
    await mended.end();
  }, 30_000);

  it('does not leave on a tile alone while the sound is kept, and does when the captions are gone', async () => {
    const m = await meeting({ stance: 'host' }, { soundKept: () => true });
    m.shows(UNHEARD);
    await m.pass(CERTAIN + 120);
    expect(m.joiner.joinCalls).toBe(1);
    expect(m.news.map(({ kind }) => kind)).toEqual(['cannot_hear']);
    m.shows(POPUP);
    await m.end();
    const gone = await meeting({ stance: 'host' }, { soundKept: () => true });
    gone.shows(POPUP);
    await gone.pass(CERTAIN + 17);
    expect(gone.joiner.joinCalls).toBe(2);
    await gone.end();
  }, 30_000);

  it('asks nobody whether the operator is there while it could not hear the answer', async () => {
    let asked = 0;
    const presence = {
      tick() {},
      roster() {},
      answer() {},
      current: () => undefined,
      here() {},
      question: () => {
        asked += 1;
        return undefined;
      },
    };
    const m = await meeting({ stance: 'meeting' }, { presence, rejoinSeconds: 0 });
    await m.pass(3);
    expect(asked).toBeGreaterThan(0);
    m.shows(POPUP);
    await m.pass(CERTAIN);
    asked = 0;
    await m.pass(30);
    expect(asked).toBe(0);
    await m.end();
  });
});

describe('back in the meeting without a word (PANT-4301)', () => {
  const NOTICE = expect.stringContaining('I take notes.');
  it('the same people: nothing', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.media().people(2);
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    expect(m.joiner.joinCalls).toBe(2);
    const before = m.spoken().length;
    m.names(['Sam', 'Riley']);
    m.media().people(2);
    m.shows(OK);
    await m.pass(30);
    expect(m.spoken()).toHaveLength(before);
    await m.end();
  }, 30_000);

  it('one left and one came, so the count is the same: the new one is told', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.media().people(2);
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    expect(m.joiner.joinCalls).toBe(2);
    const before = m.spoken().length;
    m.names(['Riley', 'Alex']);
    m.media().people(2);
    m.shows(OK);
    await m.pass(15);
    expect(m.spoken().slice(before)).toEqual([NOTICE]);
    await m.pass(60);
    expect(m.spoken().slice(before)).toHaveLength(1);
    await m.end();
  }, 30_000);

  it('a name is missing: the short notice is said to be sure', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.media().people(2);
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    const before = m.spoken().length;
    m.names(undefined);
    m.media().people(2);
    m.shows(OK);
    await m.pass(15);
    expect(m.spoken().slice(before)).toEqual([NOTICE]);
    await m.end();
  }, 30_000);

  it('a dropped connection after that opens in full again', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.media().people(2);
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    expect(m.media().spoken).toEqual([]);
    m.shows(OK);
    await m.pass(5);
    m.media().signal('lost');
    await expect.poll(() => m.joiner.joinCalls).toBe(3);
    await settle();
    expect(m.media().spoken[0]).toContain('I take notes.');
    await m.end();
  }, 30_000);
});

it('back without a word, the next breakout room still hears the whole opening (PANT-4301)', async () => {
  const m = await meeting({ stance: 'meeting' });
  m.media().people(2);
  m.shows(POPUP);
  await m.pass(CERTAIN + 62);
  expect(m.media().spoken).toEqual([]);
  m.shows(OK);
  await m.pass(2);
  await m.moves();
  expect(m.media().spoken[0]).toContain('I take notes.');
  await m.end();
}, 30_000);

describe('sound without a word, and long quiet (PANT-4301)', () => {
  it('sound in which no word was found is a banner, however often it comes, and marks no gap', async () => {
    const gaps: unknown[] = [];
    const m = await meeting({ stance: 'host' }, { holdsQuiet: () => true, onUnheard: (one) => void gaps.push(one) });
    const before = m.spoken().length;
    m.noWords();
    await m.pass(200);
    m.noWords();
    await m.pass(200);
    expect(m.states().filter((state) => state === 'hearing_lost')).toHaveLength(1);
    expect(m.joiner.joinCalls).toBe(1);
    expect(m.spoken()).toHaveLength(before);
    expect(m.news).toEqual([]);
    expect(gaps).toEqual([]);
    m.media().hear('There we are.', 'Riley');
    await settle();
    expect(m.states()).toContain('hearing_restored');
    await m.end();
  }, 30_000);

  it('several people and empty captions for ten minutes: the owner is told once, the room nothing', async () => {
    const m = await meeting({ stance: 'notes' }, { onlyNotes: () => true });
    m.media().people(3);
    const before = m.spoken().length;
    await m.pass(590);
    expect(m.news).toEqual([]);
    await m.pass(700);
    expect(m.news.map(({ kind }) => kind)).toEqual(['no_words']);
    expect(m.spoken()).toHaveLength(before);
    expect(m.states()).not.toContain('hearing_lost');
    await m.end();
  }, 60_000);
});

it('a way in that cannot tell warns nobody, however long nothing is heard (PANT-4301)', async () => {
  const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
  const clock = meetingClock();
  const news: DeafNews[] = [];
  const rig = meetingRig([{ id: joiner.id, joiner }], {
    clock,
    onDeaf: (one) => void news.push(one),
    onlyNotes: () => true,
    maxMinutes: () => 240,
  });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-phone' }, target: LINK_TARGET });
  await expect.poll(() => rig.events.at(-1)?.data.state).toBe('in_meeting');
  (joiner.media[0] as ScriptedTextMedia).people(3);
  for (let i = 0; i < 30; i += 1) {
    clock.elapse(60_000);
    await settle(3);
  }
  expect(news).toEqual([]);
  await run.leave('operator');
});

describe('only listening, with its name answered: what it says unasked (PANT-4301)', () => {
  it('neither whether the operator is there, nor a word into the quiet, nor closing words at a limit', async () => {
    let asked = 0;
    const presence = {
      tick() {},
      roster() {},
      answer() {},
      current: () => undefined,
      here() {},
      question: () => {
        asked += 1;
        return undefined;
      },
    };
    const m = await meeting({ stance: 'notes', answersToName: true }, { presence });
    await m.pass(5);
    expect(asked).toBe(0);
    await m.end();

    const behaviour = createMeetingBehaviour({
      names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
      clock: meetingClock(),
      listen: 'conversation',
      stance: 'notes',
    });
    const inner = createScriptedConversation(() => ({ say: 'Noted.' }), 'quiet');
    const held = await behaviour
      .wrap({
        begin: async () => ({
          ...inner,
          quietLine: () => 'Are you still there?',
          outcome: () => ({ action: { type: 'end' }, finalLine: 'We are out of time.' }) as never,
        }),
      })
      .begin({ channelSessionRef: 'fixture', contact: { contactId: 'meeting:test-contact', assurance: 'claimed' } });
    expect(held.quietLine?.()).toBeUndefined();
    expect(held.outcome()?.finalLine).toBeUndefined();
    behaviour.choose({ stance: 'meeting' });
    expect(held.quietLine?.()).toBe('Are you still there?');
    expect(held.outcome()?.finalLine).toBe('We are out of time.');
  });

  it('no goodbye when it is taken out, and nothing about the picture of the room', async () => {
    const m = await meeting({ stance: 'notes', answersToName: true }, {}, true);
    const before = m.spoken().length;
    expect(before).toBe(1);
    m.allows('Riley');
    await settle();
    await m.run.leave('operator');
    expect(m.spoken()).toHaveLength(before);
    expect(m.posted).toEqual([]);
  });

  it('no welcome to who comes later, only that it takes notes', async () => {
    const m = await meeting({ stance: 'notes', answersToName: true });
    m.media().hear('Hello everyone.', 'Riley');
    await settle();
    m.media().signal('participant_joined');
    await m.pass(15);
    const last = m.spoken().at(-1) ?? '';
    expect(last).toContain('I take notes.');
    expect(last).not.toContain('Welcome');
    await m.end();
  });

  it('waiting for people it asks nobody who else is coming', async () => {
    const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
    joiner.textExtras = () => ({ guests: () => 1 });
    const clock = meetingClock();
    const rig = meetingRig([{ id: joiner.id, joiner }], { clock, expectedGuests: 3 });
    const behaviour = createMeetingBehaviour({
      names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
      clock,
      listen: 'conversation',
      stance: 'notes',
    });
    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-wait' },
      target: LINK_TARGET,
      behaviour,
    });
    const spoken = () => joiner.media.flatMap((one) => (one as ScriptedTextMedia).spoken);
    await expect
      .poll(async () => {
        clock.elapse(200);
        await settle(3);
        return spoken().length;
      })
      .toBe(1);
    expect(spoken()[0]).toContain('I take notes.');
    expect(spoken()[0]).not.toContain('?');
    await run.leave('operator');
    expect(spoken()).toHaveLength(1);
  });
});
