// PANT-4301: the one place every line passes on its way into a meeting. Told to only listen, what it was about to say is
// not said and what it is saying is cut; what everybody has to be told, the operator's own words and an answer to its
// name still go through. Scripted joiner, a fake clock, invented names.
import { describe, expect, it, vi } from 'vitest';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import {
  meetingLeavingLine,
  meetingNotPersonLine,
  meetingOperatorAskedLine,
} from '../../src/meetings/behaviour/lines.js';
import { createDeafWatch, DEAF_REJOINS_TOTAL } from '../../src/meetings/deaf.js';
import type { MeetingRunnerDeps } from '../../src/meetings/runner.js';
import { createVoiceGate, LineRefused } from '../../src/meetings/voice-gate.js';
import {
  type ScriptedTextMedia,
  scriptedJoiner,
  scriptedRuntimeMedia,
  scriptedTextMedia,
} from '../support/scripted-joiner.js';
import { ANSWERS_FOR, fakeHost, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';

const QUIET: BehaviourSettings = { stance: 'notes', answersToName: false };
const ANSWERS: BehaviourSettings = { stance: 'notes', answersToName: true };

async function meeting(
  start: BehaviourSettings,
  deps: Partial<MeetingRunnerDeps> = {},
  prepare: (joiner: ReturnType<typeof scriptedJoiner>) => void = () => {},
) {
  const joiner = scriptedJoiner({ id: 'channel.meeting-a' });
  prepare(joiner);
  const clock = meetingClock();
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
    clock,
    listen: 'conversation',
    ...start,
  });
  /** The model answers when the test lets it. */
  const answers: ((say: string) => void)[] = [];
  const fake = fakeHost(() => new Promise((resolve) => answers.push((say) => resolve({ say }))));
  const rig = meetingRig([{ id: joiner.id, joiner }], { clock, host: behaviour.wrap(fake.host), ...deps });
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-gate' },
    target: LINK_TARGET,
    behaviour,
  });
  const states = () => rig.events.map(({ data }) => data.state);
  await expect.poll(states).toContain('in_meeting');
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  return {
    joiner,
    clock,
    behaviour,
    fake,
    run,
    states,
    media,
    async ask(text: string) {
      media.hear(text, 'Riley');
      await settle();
    },
    async answer(say: string) {
      answers.shift()?.(say);
      await settle();
    },
    async choose(settings: BehaviourSettings) {
      behaviour.choose(settings);
      await settle();
    },
  };
}

describe('told to only listen in the middle of it (PANT-4301)', () => {
  it('an answer the model is still thinking about is not said, and is not part of the conversation', async () => {
    const m = await meeting({ stance: 'host' });
    const before = m.media.spoken.length;
    await m.ask('What does the example plan cost?');
    await m.choose(QUIET);
    await m.answer('It is ninety dollars.');
    expect(m.media.spoken).toHaveLength(before);
    expect(m.fake.conversations[0]?.interrupted).toEqual(['']);
    await m.run.leave('operator');
  });

  it('the line being said is cut, and what waits behind it is not said', async () => {
    const m = await meeting({ stance: 'host' });
    m.media.holdSpeech = true;
    await m.ask('What does the example plan cost?');
    await m.answer('It is ninety dollars.');
    expect(m.media.spoken.at(-1)).toBe('It is ninety dollars.');
    const session = m.run.textSession();
    const waiting = expect(session?.say('And one more thing.')).rejects.toBeInstanceOf(LineRefused);
    await m.choose(QUIET);
    await waiting;
    expect(m.media.interrupts).toBe(1);
    expect(m.media.spoken.at(-1)).toBe('It is ninety dollars.');
    await m.run.leave('operator');
  });

  it('a notice everybody has to hear is let finish, and the operator still speaks through it', async () => {
    const m = await meeting({ stance: 'host' });
    m.media.holdSpeech = true;
    const session = m.run.textSession();
    void session?.say('I take notes.', { whole: true, right: 'required' });
    await settle();
    await m.choose(QUIET);
    expect(m.media.interrupts).toBe(0);
    m.media.holdSpeech = false;
    m.media.release();
    await m.run.output.speak('any', 'This is Sam, I am with you.');
    expect(m.media.spoken.slice(-2)).toEqual(['I take notes.', 'This is Sam, I am with you.']);
    await m.run.leave('operator');
  });

  for (const [asked, said] of [
    [`${NAME}, what does the example plan cost?`, true],
    ['Please stop recording.', true],
    ['What does the example plan cost?', false],
  ] as const)
    it(`allowed to answer its name, "${asked}" is ${said ? 'still answered' : 'not answered any more'}`, async () => {
      const m = await meeting({ stance: 'host' });
      await m.ask(asked);
      await m.choose(ANSWERS);
      await m.answer('Here is the answer.');
      expect(m.media.spoken.includes('Here is the answer.')).toBe(said);
      await m.run.leave('operator');
    });

  it('allowed to answer its name, "Are you a real person?" gets the fixed truthful answer', async () => {
    const m = await meeting({ stance: 'host' });
    m.media.holdSpeech = true;
    await m.ask('Are you a real person?');
    await m.choose(ANSWERS);
    expect(m.media.interrupts).toBe(0);
    m.media.holdSpeech = false;
    m.media.release();
    await settle();
    expect(m.media.spoken.includes(meetingNotPersonLine(NAME, ANSWERS_FOR))).toBe(true);
    await m.run.leave('operator');
  });

  it('allowed to answer its name, and then told not to: the answer is cut', async () => {
    const m = await meeting(ANSWERS);
    m.media.holdSpeech = true;
    await m.ask(`${NAME}, what does the example plan cost?`);
    await m.answer('It is ninety dollars.');
    expect(m.media.spoken.at(-1)).toBe('It is ninety dollars.');
    await m.choose(QUIET);
    expect(m.media.interrupts).toBe(1);
    await m.run.leave('operator');
  });

  it('asked to leave and told to only listen while it says goodbye, it leaves', async () => {
    const m = await meeting({ stance: 'host' });
    m.media.holdSpeech = true;
    await m.ask(`${NAME}, please leave the meeting.`);
    expect(m.media.spoken.at(-1)).toBe(meetingLeavingLine(NAME));
    await m.choose(QUIET);
    for (let i = 0; i < 40; i += 1) {
      m.clock.elapse(1000);
      await settle(3);
    }
    expect(m.states().at(-1)).toBe('left');
    expect(await m.run.done).toMatchObject({ state: 'ended', reason: 'asked_to_leave' });
  });

  it('waiting for more people, it waits no longer: what is said then is written down', async () => {
    const m = await meeting({ stance: 'host' }, { expectedGuests: 3 }, (joiner) => {
      joiner.textExtras = () => ({ guests: () => 1 });
    });
    m.clock.elapse(1000);
    await settle();
    expect(m.media.spoken.at(-1)).toContain('I can wait two minutes');
    const said = m.media.spoken.length;
    await m.choose(QUIET);
    m.clock.elapse(1000);
    await settle();
    await m.ask('The example plan is ready.');
    expect(m.media.spoken).toHaveLength(said);
    // The rules around it keep the model out; the conversation has it all the same.
    expect(m.run.textSession()?.speaking()).toBe(false);
    expect(m.behaviour.lastHeardAt()).toBe(m.clock.now());
    await m.run.leave('operator');
  });
});

describe('what a listener does not do either (PANT-4301)', () => {
  for (const listens of [true, false]) {
    it(`${listens ? 'warns nobody' : 'running it, it warns'} who disrupts the meeting`, async () => {
      const removed: string[] = [];
      const m = await meeting(listens ? QUIET : { stance: 'host' }, {}, (joiner) => {
        joiner.hosts = true;
        joiner.hostControls = { removePerson: async (person) => void removed.push(person) };
      });
      const before = m.media.spoken.length;
      for (const action of ['disruption', 'overstay'] as const) {
        const result = await m.run.tool?.({ id: MEETING_ID, action, person: 'Example Guest' });
        expect(result).toBe(listens ? 'unavailable' : 'warned');
      }
      expect(m.media.spoken.length - before).toBe(listens ? 0 : 2);
      // Taking somebody out without a word is the operator's to ask for.
      expect(await m.run.tool?.({ id: MEETING_ID, action: 'remove_person', person: 'Example Guest' })).toBe('removed');
      expect(removed).toEqual(['Example Guest']);
      await m.run.leave('operator');
    });

    it(`${listens ? 'does not tell' : 'running it, it tells'} the room that the operator was asked to come`, async () => {
      const m = await meeting(listens ? QUIET : { stance: 'host' });
      const before = m.media.spoken.length;
      m.fake.conversations[0]?.kill({
        cause: 'decision',
        action: { type: 'forward', targetId: 'front-desk' },
      } as Parameters<(typeof m.fake.conversations)[0]['kill']>[0]);
      await settle();
      expect(m.states()).toContain('operator_asked');
      expect(m.media.spoken.slice(before)).toEqual(listens ? [] : [meetingOperatorAskedLine(ANSWERS_FOR)]);
      await m.run.leave('operator');
    });
  }

  it('a warning that was on its way when it was told to only listen is not said, and nobody is removed', async () => {
    const m = await meeting({ stance: 'host' }, {}, (joiner) => {
      joiner.hosts = true;
      joiner.hostControls = { removePerson: async () => {} };
    });
    const before = m.media.spoken.length;
    const warned = m.run.tool?.({ id: MEETING_ID, action: 'disruption', person: 'Example Guest' });
    m.behaviour.choose(QUIET);
    expect(await warned).toBe('unavailable');
    expect(m.media.spoken).toHaveLength(before);
    await m.run.leave('operator');
  });
});

describe('the gate (PANT-4301)', () => {
  it('lets through what gives a reason, on every way in', async () => {
    let listens = false;
    const gate = createVoiceGate(() => listens);
    const text = scriptedTextMedia();
    const phone = scriptedRuntimeMedia();
    const page = scriptedTextMedia();
    const media = gate.around(text);
    const runtime = gate.around({ ...phone, welcomeMedia: () => page });
    if (media.kind !== 'text' || runtime.kind !== 'runtime') throw new Error('unreachable');
    await media.speak('one');
    listens = true;
    await expect(media.speak('two')).rejects.toBeInstanceOf(LineRefused);
    await expect(media.speak('three', undefined, () => false)).rejects.toBeInstanceOf(LineRefused);
    await media.speak('four', undefined, 'required');
    await media.speak('five', undefined, () => true);
    expect(text.spoken).toEqual(['one', 'four', 'five']);
    await expect(runtime.speak?.('six')).rejects.toBeInstanceOf(LineRefused);
    await runtime.speak?.('seven', { right: 'person' });
    expect(phone.spoken).toEqual(['seven']);
    await expect(runtime.welcomeMedia?.().speak('eight')).rejects.toBeInstanceOf(LineRefused);
    expect(page.spoken).toEqual([]);
  });

  it('cuts the reply of a way in that speaks by itself, unless that may be heard, and leaves a line that was given to it', async () => {
    let listens = false;
    let answering = false;
    const gate = createVoiceGate(
      () => listens,
      () => answering,
    );
    const interrupt = vi.fn();
    let said = () => {};
    const stands: ((() => boolean) | undefined)[] = [];
    const speak = (_line: string, opts?: { stands?: () => boolean }) => {
      stands.push(opts?.stands);
      return new Promise<void>((resolve) => (said = resolve));
    };
    const media = gate.around({ ...scriptedRuntimeMedia(), interrupt, speak });
    gate.changed();
    expect(interrupt).not.toHaveBeenCalled();
    listens = true;
    answering = true;
    gate.changed();
    expect(interrupt).not.toHaveBeenCalled();
    answering = false;
    const needed = media.kind === 'runtime' ? media.speak?.('what it keeps', { right: 'required' }) : undefined;
    gate.changed();
    expect(interrupt).toHaveBeenCalledTimes(1);
    said();
    await needed;
    // The way in asks right before the line: that one still stands, one of its own said before would not.
    expect(stands.map((ask) => ask?.())).toEqual([true]);
    listens = false;
    const mine = media.kind === 'runtime' ? media.speak?.('a question') : undefined;
    expect(stands[1]?.()).toBe(true);
    listens = true;
    expect(stands[1]?.()).toBe(false);
    said();
    await mine;
    // On its next way in, which cannot take back a line, nothing of the old one is touched.
    gate.around(scriptedRuntimeMedia());
    gate.changed();
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it('plays no more of a speech model, and stops what is playing', async () => {
    let listens = false;
    const gate = createVoiceGate(() => listens);
    const text = scriptedTextMedia();
    const play = vi.fn(async () => {});
    text.pcm = () => ({ listen() {}, play, synthesize: async () => new Uint8Array(), stop() {} });
    const media = gate.around(text);
    const pcm = media.kind === 'text' ? media.pcm?.() : undefined;
    await pcm?.play(Buffer.alloc(4));
    listens = true;
    gate.changed();
    await pcm?.play(Buffer.alloc(4));
    expect(play).toHaveBeenCalledTimes(1);
    expect(text.interrupts).toBe(1);
  });
});

it('ten good minutes give it its rejoins back, but not for ever (PANT-4301)', () => {
  let now = 0;
  const deaf = createDeafWatch(() => now);
  const facts = { runs: true, mayRejoin: true, soundKept: false, losing: true, captionsGone: true, sayAfterMs: 0 };
  const steps: (string | undefined)[] = [];
  for (let i = 0; i <= DEAF_REJOINS_TOTAL; i += 1) {
    now += 11 * 60_000;
    deaf.lost(now);
    now += 20_000;
    steps.push(deaf.due(facts));
    deaf.cameIn();
    deaf.heard();
  }
  expect(steps).toEqual([...Array(DEAF_REJOINS_TOTAL).fill('say_and_rejoin'), 'give_up']);
});
