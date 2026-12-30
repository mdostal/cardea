// PANT-4301: what it does when it hears nobody. Listening or taking part it says nothing in the room and tells the
// owner once; running the meeting it says one line, leaves, comes back and goes on, twice at most. Silence is never
// taken for it. Scripted joiner, a fake clock, invented names.
import { describe, expect, it } from 'vitest';
import type { MeetingHearingSample } from '../../src/contracts/meeting.js';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_AUDIO_GAVE_UP_START,
  MEETING_AUDIO_REJOIN_LINE,
  meetingBackLine,
} from '../../src/meetings/behaviour/lines.js';
import { HEARING_LOST_MS } from '../../src/meetings/hearing.js';
import type { DeafNews, MeetingRunnerDeps } from '../../src/meetings/runner.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { ANSWERS_FOR, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';

const OK: MeetingHearingSample = { captionsOn: true, othersSpeaking: false, othersCaptioned: false };
const POPUP: MeetingHearingSample = { captionsOn: false, othersSpeaking: false, othersCaptioned: false };
const UNHEARD: MeetingHearingSample = { captionsOn: true, othersSpeaking: true, othersCaptioned: false };

async function meeting(
  settings: Partial<BehaviourSettings> & { deafNoticeMs?: number },
  deps: Partial<MeetingRunnerDeps> = {},
) {
  const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
  const looks: ((sample: MeetingHearingSample) => void)[] = [];
  joiner.textExtras = () => ({ onHearing: (cb) => void looks.push(cb) });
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

  it('a person who comes in while it was out hears that notes are taken', async () => {
    const m = await meeting({ stance: 'meeting' });
    m.media().people(2);
    m.shows(POPUP);
    await m.pass(CERTAIN + 62);
    expect(m.joiner.joinCalls).toBe(2);
    const before = m.spoken().length;
    m.media().people(3);
    m.shows(OK);
    await m.pass(15);
    expect(m.spoken().slice(before)).toEqual([expect.stringContaining('I take notes.')]);
    await m.end();
  }, 30_000);
});
