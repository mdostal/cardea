// PANT-4311: sound is recorded only once the people there were told that sound is recorded, by whichever way in. The
// first way cannot record it and says that it takes notes; the next one can, and says so first. Scripted joiners only.
import { afterEach, describe, expect, it } from 'vitest';
import { createHostRecording } from '../../src/recording/host.js';
import { createRecordingControl, createRecordingSessions } from '../../src/recording/index.js';
import { SPARE_JOINER } from '../operations/meetings-home.js';
import { invite } from '../support/calendar-double.js';
import type { ScriptedJoinStep, ScriptedTextMedia } from '../support/scripted-joiner.js';
import { kill } from './kill.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

const FAILED: ScriptedJoinStep = { state: 'failed', reason: 'unreachable' };
const SOUND = 'The audio of this meeting is being recorded';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** In the meeting by the way that has no sound; the next in the order has it. */
async function inWithoutSound(stance: string, more: Readonly<Record<string, string>> = {}) {
  const home = await calendarHome({ linkSound: true });
  h = home;
  await home.addJoiner(SPARE_JOINER);
  const settings = { 'meetings.order': 'hosted,browser', 'meetings.record_audio': 'true', 'meetings.stance': stance };
  for (const [key, value] of Object.entries({ ...settings, ...more })) await home.set(key, value);
  home.spare.script({ state: 'joined' }, FAILED);
  /** What was said by the time sound was first asked for. */
  const before: string[][] = [];
  const { sound } = home.link;
  if (sound === undefined) throw new Error('the way in by link has no sound');
  const { open } = sound;
  sound.open = (...given) => {
    before.push([...(home.link.media.at(-1) as ScriptedTextMedia).spoken]);
    return open(...given);
  };
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  const spare = () => home.spare.media.at(-1) as ScriptedTextMedia;
  await expect.poll(() => home.spare.media.length).toBe(1);
  await expect.poll(() => spare().spoken.length).toBeGreaterThan(0);
  expect(spare().spoken.join(' ')).toContain('I take notes.');
  expect(spare().spoken.join(' ')).not.toContain(SOUND);
  return { home, before, spare };
}

describe('nobody is recorded without having been told (PANT-4311)', () => {
  it.each(['notes', 'host'])('a way with sound takes over from one without: it says so first (%s)', async (stance) => {
    const { home, before, spare } = await inWithoutSound(stance);
    spare().signal('lost');
    await home.pass(MINUTE);
    await expect.poll(() => home.link.heard).toBeDefined();
    expect(before).toHaveLength(1);
    expect(before[0]?.join(' ')).toContain(SOUND);
    // The rest of the opening is not said again to people who heard it.
    expect(before[0]?.join(' ')).not.toMatch(/How can I help/);

    // They know now: dropped once more, it goes on without a word and with its sound.
    home.link.script(FAILED);
    home.spare.script(FAILED);
    const told = await home.withStore((_meetings, store) => store.all('select told_sound from meeting_runs'));
    expect(told).toEqual([{ told_sound: 1 }]);
  });

  it('killed in between: what was said is known, and sound still waits for its line', async () => {
    const { home, before } = await inWithoutSound('notes');
    home.spare.script(FAILED);
    await kill(home);
    home.clock.elapse(MINUTE);
    await home.open();
    await home.pass(MINUTE);
    await expect.poll(() => home.link.heard).toBeDefined();
    expect(before[0]?.join(' ')).toContain(SOUND);
  });

  it('on every line, a phone line too: neither an announcement nor the first words start it before that', async () => {
    for (const fromAnnouncement of [true, undefined]) {
      let told = false;
      const started: string[] = [];
      const sessions = createRecordingSessions({ now: () => 0 });
      const recording = createHostRecording({
        receptionist: 'studio',
        policy: async () => ({ audioDefault: true }) as never,
        meeting: true,
        ownAnnouncement: true,
        channelId: 'channel.phone-plivo',
        runtimeAudioRecording: true,
        sessions,
        callerStop: createRecordingControl({ sessions, reason: 'caller_request', audit: async () => {} } as never),
        toldOfSound: () => told,
        recorder: {
          ...(fromAnnouncement === undefined ? {} : { fromAnnouncement }),
          start: async (ref) => {
            started.push(ref);
            return { recordingId: 'RE0001' };
          },
          stop: async () => {},
        },
      });
      const session = await recording.begin({ sessionId: 's', channelSessionRef: 'meeting-1' });
      const turn = { sessionId: 's', parts: [{ type: 'text', text: 'Hello there.', origin: 'party' }] } as never;
      const answer = session.handler(async function* () {});
      for await (const _event of answer(turn, new AbortController().signal));
      recording.announced('meeting-1');
      expect(started).toEqual([]);
      told = true;
      recording.announced('meeting-1');
      expect(started).toEqual(['meeting-1']);
    }
  });
});
