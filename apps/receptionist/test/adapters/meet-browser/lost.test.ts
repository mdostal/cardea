// J3.97: a bot that stops answering is noticed within the documented time; the meeting ends once, with
// that reason, and nothing tries to come back once it has ended. Before it ends, the runner tries the one
// rejoin of PANT-2764 (a dead bot does not let it in, and a join that never got in has nothing to leave).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMeetBrowserJoiner, LOST_WITHIN_MS } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { DEFAULT_REJOIN_SECONDS } from '../../../src/meetings/runner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from '../../meetings/rig.js';
import { BOT_MARKER, fakeMeetBot } from '../../support/fake-meet-bot.js';
import { BOT_URL, browserRig, MEETING } from './rig.js';

afterEach(() => {
  vi.useRealTimers();
});

const leaves = (bot: ReturnType<typeof fakeMeetBot>) => bot.calls.filter(({ tool }) => tool === 'leave_meeting').length;

describe('a bot that stops (J3.97)', () => {
  it('a dead bot ends the meeting cleanly', async () => {
    expect(LOST_WITHIN_MS).toBe(20_000);
    for (const how of ['gone', 'silent'] as const) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      const bot = fakeMeetBot();
      const clock = {
        now: Date.now,
        setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
        setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
        clearInterval: (handle: unknown) => clearInterval(handle as NodeJS.Timeout),
      };
      const joiner = createMeetBrowserJoiner({ botUrl: BOT_URL, clock, openWire: bot.openWire });
      const leave = vi.spyOn(joiner, 'leave');
      const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], { clock });
      const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-1' }, target: LINK_TARGET });
      await settle();
      expect(rig.events.at(-1)?.data.state, how).toBe('in_meeting');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rig.events.at(-1)?.data.state, how).toBe('in_meeting');

      bot.state = how;
      await vi.advanceTimersByTimeAsync(LOST_WITHIN_MS);
      // Leaving is tried once, for a few seconds, then the one rejoin (PANT-2764) gets its window.
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(DEFAULT_REJOIN_SECONDS * 1000);
      await expect(run.done, how).resolves.toMatchObject({ state: 'ended', reason: 'lost' });
      const left = rig.events.filter(({ data }) => data.state === 'left');
      expect(left.map(({ data }) => data.reason)).toEqual(['lost']);
      // A gone bot refuses the rejoin at once, so there is nothing more to leave; a silent one keeps the
      // rejoin waiting until its window closes, and that wait is left too.
      expect(leave, how).toHaveBeenCalledTimes(how === 'gone' ? 1 : 2);
      expect(rig.events.filter(({ data }) => data.state === 'rejoining')).toHaveLength(1);
      expect(JSON.stringify([rig.events, rig.logs])).not.toContain(BOT_MARKER);

      // Back again: nobody asks it anything.
      bot.state = 'up';
      const connections = bot.connections;
      const asked = [bot.calls.length, bot.reads.length];
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect([bot.calls.length, bot.reads.length], how).toEqual(asked);
      expect(bot.connections, how).toBe(connections);
      vi.useRealTimers();
    }
  });

  it('says so when it dies in the middle of a line, and forgives one look without an answer', async () => {
    const rig = browserRig();
    const { media, states } = await rig.inside();
    rig.bot.state = 'gone';
    await rig.pass(5_000);
    rig.bot.state = 'up';
    await rig.pass(30_000);
    expect(states).toEqual([]);
    rig.bot.state = 'gone';
    await media.speak('Is anybody there?');
    expect(states).toEqual(['lost']);
    await rig.joiner.leave(MEETING, 'lost');
    expect(rig.clock.pending()).toBe(0);
  });

  it('notices that it is alone, that somebody came, and that it was put out', async () => {
    const rig = browserRig();
    rig.bot.people = ['Example Desk (AI assistant) (You)'];
    const { media, states } = await rig.inside();
    // How many are there besides itself: known on listening, and at every change (PANT-3281).
    const counts: number[] = [];
    media.onPeople?.((others) => void counts.push(others));
    await settle();
    expect(states).toEqual(['alone']);
    rig.bot.people = [...rig.bot.people, 'Example Person'];
    await rig.pass(15_000);
    expect(states).toEqual(['alone', 'participant_joined']);
    rig.bot.people = rig.bot.people.slice(0, 1);
    await rig.pass(15_000);
    expect(states).toEqual(['alone', 'participant_joined', 'alone']);
    expect(counts).toEqual([0, 1, 0]);
    rig.bot.putOut();
    await rig.pass(45_000);
    expect(states.at(-1)).toBe('ended');
    await rig.joiner.leave(MEETING, 'ended');
    expect(leaves(rig.bot)).toBe(1);
  });
});
