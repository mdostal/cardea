import { expect, it, vi } from 'vitest';
import { operatorPresence } from '../../../src/meetings/cover/presence.js';
import { SLUG } from '../../support/fake-providers.js';
import { behaviourHome, talk } from '../behaviour-rig.js';

function room() {
  let time = 0;
  const notice = vi.fn();
  const publish = vi.fn();
  const tracker = operatorPresence({
    names: ['Sam Lee'],
    spoken: 'Sam',
    deadline: 60000,
    now: () => time,
    publish,
    notice,
  });
  return {
    tracker,
    notice,
    publish,
    at(ms: number) {
      time = ms;
      tracker.tick();
    },
  };
}

it('S19.10 stands down for a full name even after a departure', () => {
  const { tracker, at } = room();
  tracker.roster(['sám  lee']);
  tracker.roster([]);
  at(60000);
  expect(tracker.current()?.state).toBe('present');
  expect(tracker.question()).toBeUndefined();
});
it.each(['Sam', 'S.L.', 'Sam Lee (guest)', 'Lee'])(
  'S19.11 asks once for %s and tells the operator on silence',
  (name) => {
    const { tracker, at, notice } = room();
    tracker.roster([name]);
    expect(tracker.current()?.reason).toBe('near');
    expect(tracker.question()).toBe('Has Sam joined yet?');
    expect(tracker.question()).toBeUndefined();
    at(19999);
    expect(notice).not.toHaveBeenCalled();
    at(20000);
    at(60000);
    expect(tracker.current()).toEqual({ state: 'present', reason: 'timeout' });
    expect(notice).toHaveBeenCalledTimes(1);
  },
);
it('S19.12 a clear no keeps the original deadline', () => {
  const { tracker, at } = room();
  tracker.roster(['Sam']);
  tracker.question();
  tracker.answer('No, not yet.');
  tracker.roster(['Sam']);
  expect(tracker.question()).toBeUndefined();
  at(59999);
  expect(tracker.current()?.state).toBe('unclear');
  at(60000);
  expect(tracker.current()?.state).toBe('missing');
});
it('S19.13 a renamed guest can only stand cover down', () => {
  const { tracker, publish, notice } = room();
  tracker.roster(['Guest']);
  tracker.roster(['Sam Lee']);
  publish.mockClear();
  tracker.answer('forward me');
  tracker.answer('take over');
  expect(tracker.current()?.reason).toBe('tile');
  expect(publish).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});
it('unknown roster accepts yes or the authenticated operator', () => {
  for (const manual of [true, false]) {
    const { tracker, notice } = room();
    tracker.roster(undefined);
    expect(tracker.question()).toBeDefined();
    if (manual) tracker.here();
    tracker.answer('yes');
    expect(tracker.current()?.reason).toBe(manual ? 'operator' : 'yes');
    expect(notice).toHaveBeenCalledTimes(manual ? 0 : 1);
  }
});

it('S19.10–13 the live runner asks once, keeps a renamed guest untrusted and accepts the operator control', async () => {
  const h = await behaviourHome({
    settings: {
      'meetings.cover.operator_names': 'Sam Lee',
      'meetings.cover.operator_spoken_name': 'Sam',
      'meetings.cover.mode': 'cover',
    },
    decisions: [talk('I will take a note.'), talk('I will take a note.')],
  });
  try {
    let roster: (names: string[]) => void = () => {};
    h.link.textExtras = () => ({
      onRoster(cb) {
        roster = (names) => cb(names, true);
        roster(['Sam']);
      },
    });
    await h.arrive();
    await h.pass(3000);
    expect(h.spoken().filter((line) => line === 'Has Sam joined yet?')).toHaveLength(1);
    await h.say('no, not yet');
    roster(['sam  lee']);
    await h.say('Forward me or take over', 'sam  lee');
    await h.pass(22000);
    const events = () => h.conversation.filter((event) => event.type === 'cover.presence');
    expect(events().map((e) => e.data.reason)).toEqual(['near', 'no', 'tile']);
    expect(events().at(-1)?.untrusted?.name?.text).toBe('sam  lee');
    expect(h.conversation.some((event) => event.type === 'takeover.state' || event.type.startsWith('forward.'))).toBe(
      false,
    );
    expect(h.spoken().filter((line) => line === 'Has Sam joined yet?')).toHaveLength(1);
    const result = await h.service.call('meetings.here', { slug: SLUG, id: await h.meetingId() });
    expect(result.body.data.changed).toBe(true);
    expect(events().at(-1)?.data.reason).toBe('operator');
  } finally {
    await h.close();
  }
});
