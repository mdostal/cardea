// Where several ways into one meeting (PANT-4311) meet how it is in there and what it does when it hears nobody
// (PANT-4301): the next way goes on as the same one, a goodbye ends all ways, and leaving to hear again is no broken
// way. Scripted joiners, a fake clock, invented names.
import { describe, expect, it } from 'vitest';
import type { MeetingHearingSample } from '../../src/contracts/meeting.js';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { MEETING_AUDIO_REJOIN_LINE, meetingBackLine } from '../../src/meetings/behaviour/lines.js';
import { HEARING_LOST_MS } from '../../src/meetings/hearing.js';
import type { DeafNews, MeetingRunnerDeps, WayTried } from '../../src/meetings/runner.js';
import {
  type ScriptedJoiner,
  type ScriptedJoinStep,
  type ScriptedTextMedia,
  scriptedJoiner,
} from '../support/scripted-joiner.js';
import { ANSWERS_FOR, fakeHost, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';

const OK: MeetingHearingSample = { captionsOn: true, othersSpeaking: false, othersCaptioned: false };
const DEAF: MeetingHearingSample = { captionsOn: false, othersSpeaking: false, othersCaptioned: false };
const A = 'channel.meeting-a';
const B = 'channel.meeting-b';
const IN: ScriptedJoinStep = { state: 'joined' };
const FAILED: ScriptedJoinStep = { state: 'failed', reason: 'unreachable' };
const NOTICE = 'I take notes.';

async function meeting(
  steps: { a: ScriptedJoinStep[]; b?: ScriptedJoinStep[] },
  settings: Partial<BehaviourSettings> = {},
  deps: Partial<MeetingRunnerDeps> = {},
) {
  const looks: ((sample: MeetingHearingSample) => void)[] = [];
  const order: { by: string; media: ScriptedTextMedia }[] = [];
  let live = 0;
  let most = 0;
  const joiners = [scriptedJoiner({ id: A, steps: steps.a }), scriptedJoiner({ id: B, steps: steps.b ?? [IN] })];
  for (const joiner of joiners) {
    joiner.textExtras = () => ({
      onHearing: (cb) => void looks.push(cb),
      onRoster: (cb) => cb(['Riley', 'Sam'], true),
    });
    const { join, leave } = joiner;
    joiner.join = async (...given) => {
      live += 1;
      most = Math.max(most, live);
      const result = await join.apply(joiner, given);
      if (result.state === 'joined') order.push({ by: joiner.id, media: joiner.media.at(-1) as ScriptedTextMedia });
      else live -= 1;
      return result;
    };
    let left = 0;
    joiner.leave = async (...given) => {
      await leave.apply(joiner, given);
      const ins = order.filter(({ by }) => by === joiner.id).length;
      if (left < ins) {
        left = ins;
        live -= 1;
      }
    };
  }
  const clock = meetingClock();
  const news: DeafNews[] = [];
  const tried: WayTried[] = [];
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
    clock,
    listen: 'conversation',
    ...settings,
  });
  const rig = meetingRig(
    joiners.map((joiner) => ({ id: joiner.id, joiner })),
    {
      clock,
      host: behaviour.wrap(fakeHost().host),
      onDeaf: (one) => void news.push(one),
      onWay: (one) => void tried.push(one),
      ...deps,
    },
  );
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-both' },
    target: LINK_TARGET,
    behaviour,
  });
  const media = () => order.at(-1)?.media as ScriptedTextMedia;
  await expect.poll(() => rig.events.map(({ data }) => data.state)).toContain('in_meeting');
  await settle();
  media().people(2);
  let sample = OK;
  return {
    clock,
    news,
    tried,
    run,
    behaviour,
    media,
    joins: () => (joiners as ScriptedJoiner[]).map((one) => one.joinCalls),
    most: () => most,
    by: () => order.map((one) => one.by),
    shows(next: MeetingHearingSample) {
      sample = next;
    },
    async pass(seconds: number) {
      for (let i = 0; i < seconds; i += 1) {
        clock.elapse(1000);
        looks.at(-1)?.(sample);
        await settle(6);
      }
    },
    async drops() {
      media().signal('lost');
      await settle();
    },
  };
}
/** Long enough that it left and came back once, and too short for a second time. */
const CERTAIN = HEARING_LOST_MS / 1000 + 25;

describe('the next way goes on as the same one', () => {
  it('no second introduction and no second notice, and what was chosen meanwhile holds', async () => {
    const m = await meeting({ a: [IN, FAILED] }, { stance: 'host' });
    expect(m.media().spoken.join(' ')).toContain(NOTICE);
    m.behaviour.choose({ stance: 'notes', answersToName: false });
    await m.drops();
    await expect.poll(m.by).toEqual([A, B]);
    m.media().people(2);
    await m.pass(30);
    expect(m.behaviour.stance()).toBe('notes');
    m.media().hear(`${NAME}, what do you think?`, 'Riley');
    await m.pass(10);
    expect(m.media().spoken).toEqual([]);
    expect(m.most()).toBe(1);
    await m.run.leave('operator');
  }, 30_000);

  it('running the meeting it says only that it is back', async () => {
    const m = await meeting({ a: [IN, FAILED] }, { stance: 'host' });
    await m.drops();
    await expect.poll(m.by).toEqual([A, B]);
    m.media().people(2);
    await m.pass(15);
    expect(m.media().spoken[0]).toBe(meetingBackLine());
    expect(m.media().spoken.join(' ')).not.toContain(NOTICE);
    await m.run.leave('operator');
  }, 30_000);

  it('the line went before its first words were out: the next way says them in full', async () => {
    const silent = scriptedJoiner({ id: A, steps: [IN, FAILED] });
    let cut: (error: Error) => void = () => {};
    silent.textExtras = () => ({
      speak: () =>
        new Promise<void>((_said, broke) => {
          cut = broke;
        }),
    });
    const next = scriptedJoiner({ id: B });
    const rig = meetingRig([silent, next].map((joiner) => ({ id: joiner.id, joiner })));
    const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-cut' }, target: LINK_TARGET });
    await expect.poll(() => silent.media.length).toBe(1);
    await settle();
    (silent.media[0] as ScriptedTextMedia).signal('lost');
    cut(new Error('the line is gone'));
    await expect.poll(() => (next.media[0] as ScriptedTextMedia | undefined)?.spoken.join(' ') ?? '').toContain(NOTICE);
    await run.leave('operator');
  });
});

describe('a goodbye is a no to every way', () => {
  it('sent away, and the line drops while it says goodbye: no next way', async () => {
    const m = await meeting({ a: [IN] });
    m.media().hear(`${NAME}, please leave the meeting.`, 'Riley');
    await settle();
    expect(m.behaviour.goesAway()).toBe(true);
    await m.drops();
    expect(await m.run.done).toMatchObject({ state: 'ended', reason: 'asked_to_leave' });
    expect(m.joins()).toEqual([1, 0]);
  });

  it('"wait" keeps it, and then a drop is a drop again', async () => {
    const m = await meeting({ a: [IN, FAILED] });
    m.media().hear(`${NAME}, please leave the meeting.`, 'Riley');
    await settle();
    expect(m.behaviour.goesAway()).toBe(true);
    m.media().hear('Wait, please stay.', 'Riley');
    await settle();
    expect(m.behaviour.goesAway()).toBe(false);
    await m.drops();
    await expect.poll(m.by).toEqual([A, B]);
    await m.run.leave('operator');
  });
});

describe('leaving to hear again is no broken way', () => {
  it('it comes back the same way, one at a time, and the goes for a dropped line are all left', async () => {
    const m = await meeting({ a: [IN, IN, IN] }, { stance: 'host' }, {});
    m.shows(DEAF);
    await m.pass(CERTAIN);
    expect(m.media().spoken.join(' ')).not.toContain(NOTICE);
    expect(m.by()).toEqual([A, A]);
    expect(m.tried).toEqual([{ joinerId: A, came: 'joined' }]);
    m.shows(OK);
    await m.pass(5);
    // The one go for a dropped line was not used up by it.
    await m.drops();
    await expect.poll(m.by).toEqual([A, A, A]);
    expect(m.tried.map(({ came }) => came)).toEqual(['joined', 'dropped', 'joined']);
    expect(m.most()).toBe(1);
    expect(m.joins()).toEqual([3, 0]);
    await m.run.leave('operator');
  }, 30_000);

  it('it does not get back in: the next way, and the owner hears nothing of being out', async () => {
    const m = await meeting({ a: [IN, FAILED] }, { stance: 'host' });
    const first = m.media();
    m.shows(DEAF);
    await m.pass(CERTAIN);
    expect(first.spoken).toContain(MEETING_AUDIO_REJOIN_LINE);
    await expect.poll(m.by).toEqual([A, B]);
    expect(m.media().spoken[0]).toBe(meetingBackLine());
    expect(m.news.map(({ kind }) => kind)).not.toContain('not_back');
    expect(m.most()).toBe(1);
    await m.run.leave('operator');
  }, 30_000);

  it('nothing gets back in: the owner is told once, and it ends as lost; a no at the door stays a no', async () => {
    const m = await meeting({ a: [IN, FAILED], b: [FAILED] }, { stance: 'host' });
    m.shows(DEAF);
    await m.pass(CERTAIN);
    expect(await m.run.done).toMatchObject({ state: 'ended', reason: 'lost' });
    expect(m.news.filter(({ kind }) => kind === 'not_back')).toHaveLength(1);
    expect(m.joins()).toEqual([2, 1]);

    const no = await meeting({ a: [IN, { state: 'refused', reason: 'not_admitted' }] }, { stance: 'host' });
    no.shows(DEAF);
    await no.pass(CERTAIN);
    expect(await no.run.done).toMatchObject({ state: 'ended', reason: 'not_admitted' });
    expect(no.joins()).toEqual([2, 0]);
  }, 30_000);

  it('taking part it tells only the owner and joins nothing where no way back is allowed', async () => {
    const m = await meeting({ a: [IN] }, { stance: 'notes' }, { rejoinSeconds: 0 });
    m.shows(DEAF);
    await m.pass(CERTAIN + 40);
    expect(m.news.map(({ kind }) => kind)).toEqual(['cannot_hear']);
    expect(m.joins()).toEqual([1, 0]);
    await m.run.leave('operator');
  }, 30_000);
});
