// s19 (cover for me), s19-ask-first: it asks the operator before it starts, with fakes only.
// - S19.20: N=5 and two guests at 10:03 → exactly one ask, "2 people are waiting" and "I start at 10:05".
// - S19.21: wait_5 moves the start to 10:10; after three waits a fourth is refused.
// - S19.22: start_now at 10:04 steps in at once; no answer steps in at 10:05.
// - S19.23: meetings.cover.say wait the day before → it never hosts and sends no ask.
// - S19.24: "start now" written back on a notice → nothing happens; the start stays at N.
// - S19.25: cancel → says the fixed line once and leaves; no booking operation.
import { describe, expect, it } from 'vitest';
import {
  type CoverDecision,
  type CoverSay,
  coverAskLine,
  coverCancelLine,
  createCoverAsk,
} from '../../../src/meetings/cover/ask.js';
import { attachCoverAsk, waitingForOperator } from '../../../src/meetings/cover/live.js';
import { operatorPresence } from '../../../src/meetings/cover/presence.js';

const ZONE = 'UTC';
const at = (hhmm: string): number => Date.parse(`2026-12-24T${hhmm}:00Z`);

function fakeClock(start: number) {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { due: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn: () => void, ms: number) {
      seq += 1;
      timers.set(seq, { due: now + ms, fn });
      return seq;
    },
    clearTimeout(handle: unknown) {
      timers.delete(handle as number);
    },
    /** Moves time to `to`, firing every timer due on the way, in order. */
    advance(to: number) {
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.due <= to).sort((a, b) => a[1].due - b[1].due)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].due;
        due[1].fn();
      }
      now = to;
    },
    pending: () => timers.size,
  };
}

function rig(opts: { joinedAt?: string; afterMinutes?: number; said?: CoverSay } = {}) {
  const clock = fakeClock(at(opts.joinedAt ?? '09:59'));
  const seen: CoverDecision[] = [];
  const ask = createCoverAsk({
    clock,
    startsAt: at('10:00'),
    afterMinutes: opts.afterMinutes ?? 5,
    ...(opts.said === undefined ? {} : { said: opts.said }),
    on: (d) => seen.push(d),
  });
  return { clock, ask, seen, asks: () => seen.filter((d) => d.type === 'asked') };
}

describe('s19-ask-first: the controller', () => {
  it('S19.20: two guests at 10:03 get exactly one ask, naming them and the 10:05 start', () => {
    const { clock, ask, asks } = rig();
    clock.advance(at('10:02'));
    expect(asks()).toHaveLength(0); // nobody besides the assistant: nothing is asked
    ask.people(2);
    clock.advance(at('10:03'));
    ask.people(2);
    clock.advance(at('10:04'));
    expect(asks()).toHaveLength(1);
    const one = asks()[0];
    if (one?.type !== 'asked') throw new Error('no ask');
    expect(one.startsAt).toBe(at('10:05'));
    const line = coverAskLine(one.waiting, 'Weekly sync', one.startsAt, ZONE);
    expect(line).toContain('2 people are waiting');
    expect(line).toContain('I start at 10:05');
    expect(line).toBe('2 people are waiting in Weekly sync. I start at 10:05.');
    expect(coverAskLine(1, undefined, one.startsAt, ZONE)).toBe('1 person is waiting. I start at 10:05.');
  });

  it('asks at once when N is 2 or less, as soon as somebody is there', () => {
    const { clock, ask, asks } = rig({ afterMinutes: 2 });
    clock.advance(at('10:00'));
    expect(asks()).toHaveLength(0);
    ask.people(1);
    expect(asks()).toHaveLength(1);
  });

  it('S19.21: wait_5 moves the start to 10:10; a fourth wait is refused and no longer offered', () => {
    const { clock, ask, seen, asks } = rig();
    ask.people(2);
    clock.advance(at('10:03'));
    const first = ask.reply('wait_5');
    expect(first).toMatchObject({ ok: true, startsAt: at('10:10'), waitsLeft: 2 });
    clock.advance(at('10:07'));
    expect(asks()).toHaveLength(1);
    clock.advance(at('10:08'));
    expect(asks()).toHaveLength(2); // asked again two minutes before the new start
    expect(ask.reply('wait_5')).toMatchObject({ ok: true, startsAt: at('10:15') });
    const third = ask.reply('wait_5');
    expect(third).toMatchObject({ ok: true, startsAt: at('10:20'), waitsLeft: 0 });
    clock.advance(at('10:18'));
    const last = asks().at(-1);
    if (last?.type !== 'asked') throw new Error('no ask');
    expect(last.offers).not.toContain('wait_5');
    const fourth = ask.reply('wait_5');
    expect(fourth.ok).toBe(false);
    expect(ask.status().startsAt).toBe(at('10:20'));
    expect(seen.some((d) => d.type === 'started')).toBe(false);
  });

  it('S19.22: start_now at 10:04 steps in at once', () => {
    const { clock, ask, seen } = rig();
    ask.people(2);
    clock.advance(at('10:04'));
    expect(ask.reply('start_now')).toMatchObject({ ok: true, phase: 'hosting' });
    expect(seen.at(-1)).toEqual({ type: 'started', why: 'start_now' });
    expect(clock.pending()).toBe(0);
  });

  it('S19.22: with no answer it steps in at 10:05', () => {
    const { clock, ask, seen } = rig();
    ask.people(2);
    clock.advance(at('10:04'));
    expect(seen.some((d) => d.type === 'started')).toBe(false);
    clock.advance(at('10:05'));
    expect(seen.at(-1)).toEqual({ type: 'started', why: 'no_answer' });
    expect(ask.status().phase).toBe('hosting');
  });

  it('told to only listen it never starts, asks no more, and hands nothing back to carry on (PANT-4301)', () => {
    const { clock, ask, seen } = rig({ said: 'late' });
    ask.listenOnly();
    ask.people(2);
    clock.advance(at('10:30'));
    expect(seen).toEqual([{ type: 'notes', why: 'notes_only' }]);
    expect(ask.reply('start_now').ok).toBe(false);

    const hosting = rig();
    hosting.ask.people(2);
    hosting.clock.advance(at('10:06'));
    expect(hosting.ask.status().phase).toBe('hosting');
    hosting.ask.listenOnly();
    expect(hosting.ask.status().phase).toBe('notes');
    expect(hosting.ask.reply('carry_on').ok).toBe(false);

    const back = rig();
    back.ask.people(2);
    back.clock.advance(at('10:06'));
    back.ask.handBack('button');
    back.ask.listenOnly();
    expect(back.ask.reply('carry_on').ok).toBe(false);
  });

  it('never starts alone: with nobody there the start waits, then it asks and starts 2 minutes later', () => {
    const { clock, ask, seen, asks } = rig();
    clock.advance(at('10:30'));
    expect(seen).toHaveLength(0);
    ask.people(1);
    expect(asks()).toHaveLength(1);
    expect(ask.status().startsAt).toBe(at('10:32'));
    clock.advance(at('10:32'));
    expect(seen.at(-1)).toEqual({ type: 'started', why: 'no_answer' });
  });

  it('an operator who is in the room is not asked, and nothing starts at N', () => {
    const { clock, ask, seen } = rig();
    const presence = operatorPresence({
      names: ['Sam Lee'],
      spoken: 'Sam',
      deadline: at('10:05'),
      now: clock.now,
      publish: ({ state }) => {
        if (state === 'present') ask.people(0);
      },
      notice: () => {},
    });
    ask.people(waitingForOperator(2, presence));
    clock.advance(at('10:01'));
    presence.roster(['Ana', 'sam  lee']);
    ask.people(waitingForOperator(3, presence));
    clock.advance(at('10:20'));
    expect(seen).toEqual([]);
  });

  it('a late join asks at once and starts 2 minutes later (G17)', () => {
    const { clock, ask, seen, asks } = rig({ joinedAt: '10:12' });
    ask.people(3);
    expect(asks()).toHaveLength(1);
    expect(ask.status().startsAt).toBe(at('10:14'));
    clock.advance(at('10:14'));
    expect(seen.at(-1)).toEqual({ type: 'started', why: 'no_answer' });
  });

  it('S19.23: said wait ahead of time → notes only, never an ask, never hosting', () => {
    const { clock, ask, seen } = rig({ said: 'wait' });
    ask.people(4);
    clock.advance(at('11:00'));
    expect(seen).toEqual([{ type: 'notes', why: 'said_wait' }]);
    expect(ask.status().phase).toBe('notes');
    expect(ask.reply('start_now').ok).toBe(false);
  });

  it('said late starts without asking once somebody is there; a later word replaces it', () => {
    const late = rig({ said: 'late' });
    late.clock.advance(at('09:59'));
    expect(late.seen).toHaveLength(0);
    late.ask.people(1);
    expect(late.seen).toEqual([{ type: 'started', why: 'said_late' }]);

    const changed = rig({ said: 'late' });
    expect(changed.ask.say('wait')).toMatchObject({ ok: true, phase: 'notes' });
    changed.ask.people(2);
    expect(changed.seen).toEqual([{ type: 'notes', why: 'said_wait' }]);
    expect(changed.ask.say('late').ok).toBe(false); // too late once it settled
  });

  it('S19.25: cancel leaves, once', () => {
    const { clock, ask, seen } = rig();
    ask.people(2);
    clock.advance(at('10:03'));
    expect(ask.reply('cancel')).toMatchObject({ ok: true, phase: 'left' });
    expect(ask.reply('cancel').ok).toBe(false);
    clock.advance(at('11:00'));
    expect(seen.filter((d) => d.type === 'cancelled')).toHaveLength(1);
    expect(seen.some((d) => d.type === 'started')).toBe(false);
    expect(coverCancelLine('Sam')).toBe("Sam can't make it to this meeting. I will let Sam know you were here.");
  });

  it('notes_only keeps notes and is final', () => {
    const { clock, ask, seen } = rig();
    ask.people(2);
    clock.advance(at('10:03'));
    ask.reply('notes_only');
    clock.advance(at('11:00'));
    expect(seen.at(-1)).toEqual({ type: 'notes', why: 'notes_only' });
    expect(ask.status().phase).toBe('notes');
  });
});

// What the operator sees and what the meeting does: the live view's events, the push, the notice, the
// cancel line and leaving, with fakes for every outside part.
function live(opts: { said?: CoverSay; push?: (id: string) => Promise<void> } = {}) {
  const clock = fakeClock(at('09:59'));
  const events: { meetingId: string; type: string; data: Record<string, unknown> }[] = [];
  const pushes: unknown[][] = [];
  const notices: string[] = [];
  const spoken: string[] = [];
  const order: string[] = [];
  const warnings: string[] = [];
  const ask = attachCoverAsk({
    meetingId: 'm-1',
    startsAt: at('10:00'),
    afterMinutes: 5,
    ...(opts.said === undefined ? {} : { said: opts.said }),
    title: 'Quarterly review',
    timeZone: ZONE,
    spokenName: 'Sam',
    clock,
    publish: (event) => events.push(event),
    push: async (...args: unknown[]) => {
      pushes.push(args);
      await opts.push?.(String(args[0]));
    },
    notify: async (text) => {
      notices.push(text);
    },
    link: (id) => `https://operator.example/ui/live/${id}`,
    speak: async (line) => {
      spoken.push(line);
      order.push('speak');
    },
    leave: async () => {
      order.push('leave');
    },
    warn: (_error, message) => warnings.push(message),
  });
  const steps = () => events.map(({ data }) => data.step);
  return { clock, ask, events, pushes, notices, spoken, order, warnings, steps };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('s19-ask-first: in a running meeting', () => {
  it('S19.20: the ask goes to the live view, a push with the meeting id only, and a notice with a link', async () => {
    const rig = live();
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    await settle();
    expect(rig.steps()).toEqual(['asked']);
    const [asked] = rig.events;
    expect(asked?.data).toMatchObject({ step: 'asked', waiting: 2, startsAtMs: at('10:05'), waitsLeft: 3 });
    // The title stays out of the event; it is said only to the operator.
    expect(JSON.stringify(asked)).not.toContain('Quarterly');
    expect(rig.pushes).toEqual([['m-1']]);
    expect(rig.notices).toHaveLength(1);
    expect(rig.notices[0]).toContain('2 people are waiting');
    expect(rig.notices[0]).toContain('I start at 10:05');
    expect(rig.notices[0]).toContain('https://operator.example/ui/live/m-1');
  });

  it('a push that fails changes nothing: it still starts at N', async () => {
    const rig = live({ push: async () => Promise.reject(new Error('push service down')) });
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    await settle();
    expect(rig.warnings).toContain('the cover push could not be sent');
    rig.clock.advance(at('10:05'));
    expect(rig.steps()).toEqual(['asked', 'started']);
    expect(rig.events.at(-1)?.data).toMatchObject({ why: 'no_answer', startsAtMs: at('10:05') });
  });

  it('S19.22: start_now is published as a reply, then the start', () => {
    const rig = live();
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    rig.clock.advance(at('10:04'));
    expect(rig.ask.reply('start_now').ok).toBe(true);
    expect(rig.steps()).toEqual(['asked', 'started', 'reply']);
    expect(rig.events.find(({ data }) => data.step === 'started')?.data.why).toBe('start_now');
  });

  it('S19.24: "start now" written back on a notice is not read; the start stays at N', async () => {
    const rig = live();
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    await settle();
    // The notice is outbound only: the ask has no way in for text, and the only answers are reply and say.
    // A stop from the room (s19-step-in) and a hand-back (s19-hand-back) only ever take hosting away; they cannot
    // start anything.
    expect(Object.keys(rig.ask).sort()).toEqual([
      'close',
      'handBack',
      'handedBack',
      'listenOnly',
      'people',
      'reply',
      'say',
      'status',
      'stopHosting',
    ]);
    const written = 'start now';
    expect(rig.notices.some((text) => text.includes(written))).toBe(false);
    rig.clock.advance(at('10:04'));
    expect(rig.steps()).toEqual(['asked']);
    expect(rig.ask.status().startsAt).toBe(at('10:05'));
    rig.clock.advance(at('10:05'));
    expect(rig.events.at(-1)?.data).toMatchObject({ step: 'started', why: 'no_answer' });
  });

  it('S19.23: said wait → no ask, no push, no notice, never started', async () => {
    const rig = live({ said: 'wait' });
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    rig.clock.advance(at('10:30'));
    await settle();
    expect(rig.steps()).not.toContain('asked');
    expect(rig.steps()).not.toContain('started');
    expect(rig.pushes).toEqual([]);
    expect(rig.notices).toEqual([]);
  });

  it('S19.25: cancel says the fixed line once, then leaves; no booking operation', async () => {
    const rig = live();
    rig.clock.advance(at('10:03'));
    rig.ask.people(2);
    expect(rig.ask.reply('cancel').ok).toBe(true);
    expect(rig.ask.reply('cancel').ok).toBe(false);
    await settle();
    expect(rig.spoken).toEqual([coverCancelLine('Sam')]);
    expect(rig.spoken[0]).toBe("Sam can't make it to this meeting. I will let Sam know you were here.");
    expect(rig.order).toEqual(['speak', 'leave']);
    expect(rig.events.find(({ data }) => data.step === 'stopped')?.data.why).toBe('cancel');
    // No booking operation: the meeting has no calendar part to call (its deps are above, all fakes).
  });
});
