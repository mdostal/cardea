// PANT-4933: hosting, it waits for the guest. Nobody but a note-taker in the room is no reason to leave after five
// quiet minutes: it stays until `meetings.guest_wait_minutes`, the booked end or its longest stay, tells the owner
// once, and leaves as "the guest did not come". The silence rule starts with the first person. Scripted joiner, a
// fake clock, invented names.
import { describe, expect, it } from 'vitest';
import { type BehaviourSettings, createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { SILENT_MS } from '../../src/meetings/behaviour/leave-rules.js';
import type { MeetingRunnerDeps } from '../../src/meetings/runner.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { ANSWERS_FOR, LINK_TARGET, MEETING_ID, meetingClock, meetingRig, NAME, settle } from './rig.js';
import { MINUTE } from './store-rig.js';

async function meeting(
  settings: Partial<BehaviourSettings>,
  deps: Partial<MeetingRunnerDeps> = {},
  scheduledMinutes?: number,
) {
  const joiner = scriptedJoiner();
  const clock = meetingClock();
  const told: { since: number; waitsUntil?: number }[] = [];
  const rig = meetingRig([{ id: joiner.id, joiner }], {
    clock,
    maxMinutes: () => 60,
    onNoGuest: (news) => void told.push(news),
    ...deps,
  });
  const behaviour = createMeetingBehaviour({
    names: { receptionistName: NAME, answersFor: ANSWERS_FOR },
    clock,
    listen: 'conversation',
    ...settings,
  });
  const joinedAt = clock.now();
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-guest' },
    target: LINK_TARGET,
    behaviour,
    ...(scheduledMinutes === undefined ? {} : { scheduledEnd: joinedAt + scheduledMinutes * MINUTE }),
  });
  let left: string | undefined;
  void run.done.then((result) => {
    left = result.reason;
  });
  const states = () => rig.events.map(({ data }) => (data.reason ? `${data.state}:${data.reason}` : data.state));
  await expect.poll(states).toContain('in_meeting');
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  return {
    rig,
    media,
    told,
    states,
    joinedAt,
    left: () => left,
    /** Minutes go by, a look at the meeting each second. */
    async pass(minutes: number) {
      for (let i = 0; i < minutes * 60 && left === undefined; i += 1) {
        clock.elapse(1000);
        await settle(3);
      }
    },
    async end() {
      if (left === undefined) await run.leave('operator');
    },
  };
}

describe('a host waits for the guest (PANT-4933)', () => {
  it('with only a note-taker it stays to the booked end, tells the owner once, and leaves as a no-show', async () => {
    const m = await meeting({ stance: 'host' }, { guestAlertMinutes: () => 5 }, 30);
    // The note-taker is not counted: the way in says it is alone.
    m.media.signal('alone');
    expect(m.states()).toContain('waiting_for_guest');
    await m.pass(4);
    expect(m.told).toEqual([]);
    await m.pass(2);
    expect(m.told).toEqual([{ since: m.joinedAt, waitsUntil: m.joinedAt + 30 * MINUTE }]);
    expect(m.states()).toContain('waiting_for_guest:no_show');
    // Five quiet minutes, and more, are no reason to go.
    await m.pass(23);
    expect(m.left()).toBeUndefined();
    expect(m.told).toHaveLength(1);
    await m.pass(2);
    expect(m.left()).toBe('no_show');
    expect(m.states()).not.toContain('guest_arrived');
  }, 60_000);

  it('waits as long as `meetings.guest_wait_minutes` says, and never tells with the alert at 0', async () => {
    const m = await meeting({ stance: 'host' }, { guestWaitMinutes: () => 10, guestAlertMinutes: () => 0 }, 30);
    m.media.signal('alone');
    await m.pass(9.9);
    expect(m.left()).toBeUndefined();
    await m.pass(0.2);
    expect(m.left()).toBe('no_show');
    expect(m.told).toEqual([]);
  }, 60_000);

  it('the silence rule starts with the first person', async () => {
    const m = await meeting({ stance: 'host' }, { guestAlertMinutes: () => 5 }, 60);
    m.media.signal('alone');
    await m.pass(8);
    m.media.signal('participant_joined');
    await m.pass(0.1);
    expect(m.states()).toContain('guest_arrived');
    expect(m.told).toHaveLength(1);
    await m.pass(SILENT_MS / MINUTE - 0.5);
    expect(m.left()).toBeUndefined();
    await m.pass(1);
    expect(m.left()).toBe('silent');
  }, 60_000);

  it('taking part, not hosting, it keeps the usual five quiet minutes', async () => {
    const m = await meeting({ stance: 'meeting' }, { guestAlertMinutes: () => 5 }, 30);
    m.media.signal('alone');
    await m.pass(SILENT_MS / MINUTE + 0.1);
    expect(m.left()).toBe('silent');
    expect(m.told).toEqual([]);
    expect(m.states()).not.toContain('waiting_for_guest');
  }, 60_000);
});
