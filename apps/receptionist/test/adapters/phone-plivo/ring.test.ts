// PANT-4151: putting a caller through on calls of Cardea's own. The caller stays on their stream while one phone
// after the other is rung; whoever presses 1 meets them in a room. Everything that can arrive together or twice on a
// real line is played here against a simulated phone company. Invented numbers only.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPutThrough,
  HOLD_LINES,
  hadEnough,
  JOIN_MS,
  type PutThroughEnd,
  RING_STOP_MS,
  RING_WINDOW_MS,
  SETTLED_MS,
  WORD_EVERY_MS,
} from '../../../src/adapters/channel/phone-plivo/ring.js';
import type { RingStarted } from '../../../src/phone/ring-target.js';
import { noLineLine } from '../../../src/phone/wiring.js';
import { fakeClock } from '../../support/scripted-conversation.js';

const PHONES: Record<string, string> = { desk: '+15550100142', studio: '+15550100143', porch: '+15550100144' };
const settle = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

function ringing(
  more: { phones?: string[]; ring?: (target: string) => Promise<RingStarted>; recording?: Promise<void> } = {},
) {
  const { clock, timers, elapse } = fakeClock();
  const phones = more.phones ?? ['desk'];
  const rung: { target: string; request: string }[] = [];
  const said: string[] = [];
  const results: string[] = [];
  const ended: string[] = [];
  const moved: string[] = [];
  const logged: Record<string, unknown>[] = [];
  let streamClosed = 0;
  let end: PutThroughEnd | undefined;
  const put = createPutThrough({
    first: phones[0] as string,
    ringSeconds: 25,
    next: async (tried) => phones.find((one) => !tried.includes(one)),
    ring:
      more.ring ??
      (async (target) => {
        const request = randomUUID();
        rung.push({ target, request });
        return { rang: true, request, number: PHONES[target] as string };
      }),
    numbers: {
      cancel: async (request) => void ended.push(`cancel ${request}`),
      hangUp: async (leg) => void ended.push(`hangup ${leg}`),
      moveTo: async (call, address) => void moved.push(`${call} ${address}`),
    },
    callId: 'caller',
    room: 'room-1',
    ringUrl: 'https://cardea.example/ring',
    resultUrl: 'https://cardea.example/result',
    offer: () => 'Call from Riley Sample about a book. Press 1 to take it, or 2 to pass.',
    say: (line) => void said.push(line),
    beforeJoin: () => more.recording ?? Promise.resolve(),
    closeStream() {
      streamClosed += 1;
    },
    attempted: () => {},
    result: (target, reached) => void results.push(`${target} ${reached}`),
    after(ms, run) {
      const timer = timers.setInterval(() => {
        timers.clearInterval(timer);
        run();
      }, ms);
      return () => timers.clearInterval(timer);
    },
    now: () => clock.now(),
    log: (fields) => void logged.push(fields),
  });
  void put.done.then((how) => {
    end = how;
  });
  /** Time passes a second at a time, so what one timer starts is waited for by the next. */
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 1000) {
      elapse(Math.min(1000, left));
      await settle();
    }
  };
  /** The person's side of the n-th phone. */
  const person = (n: number) => {
    const leg = randomUUID();
    const post = async (fields: Record<string, string>) => {
      const one = rung[n];
      const xml = await put.leg(
        new URLSearchParams({
          CallUUID: leg,
          RequestUUID: one?.request ?? '',
          To: (PHONES[one?.target ?? ''] ?? '').slice(1),
          ...fields,
        }),
      );
      await settle();
      return xml;
    };
    return {
      leg,
      answers: () => post({ CallStatus: 'in-progress' }),
      presses: (Digits: string) => post({ Digits }),
      hangsUp: () => post({ Event: 'Hangup', HangupCause: 'NORMAL_CLEARING' }),
      post,
    };
  };
  return {
    put,
    wait,
    person,
    rung,
    said,
    results,
    ended,
    moved,
    logged,
    end: () => end,
    streamClosed: () => streamClosed,
  };
}

describe('somebody takes the call', () => {
  it('hears who calls twice with the keys last, presses 1, and both are sent into the same room', async () => {
    const h = ringing();
    await settle();
    expect(h.rung).toHaveLength(1);
    const person = h.person(0);
    const offer = (await person.answers()) ?? '';
    expect(offer.match(/<GetDigits /g)).toHaveLength(2);
    expect(offer.match(/Press 1 to take it, or 2 to pass\.<\/Speak>/g)).toHaveLength(2);
    // Two waits for a key after two readings: more than 20 s before the call ends by itself.
    expect(
      [...offer.matchAll(/ timeout="(\d+)"/g)].map(([, s]) => Number(s)).reduce((a, b) => a + b, 0),
    ).toBeGreaterThan(20);
    expect(h.streamClosed()).toBe(0);
    const room = (await person.presses('1')) ?? '';
    expect(room).toMatch(/^<Conference [^>]*endConferenceOnExit="true"[^>]*maxMembers="2"[^>]*>room-1<\/Conference>$/);
    expect(h.streamClosed()).toBe(1);
    const caller = h.put.callerArrives() ?? '';
    expect(caller).toContain('>room-1</Conference>');
    expect(caller).toContain('action="https://cardea.example/result"');
    expect(h.results).toEqual([]);
    await h.wait(SETTLED_MS);
    expect(h.results).toEqual(['desk yes']);
    await h.wait(600_000);
    expect(h.end()).toBeUndefined();
    expect(h.said).toEqual([]);
    expect(h.put.callerDone(true)).toBe(true);
    await settle();
    expect(h.end()).toBe('joined');
    // The person is not left alone in the room.
    expect(h.ended).toEqual([`hangup ${person.leg}`]);
  });

  it('the answer arrives before the phone company confirmed the ringing', async () => {
    let confirm!: (started: RingStarted) => void;
    const h = ringing({
      ring: () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    });
    const request = randomUUID();
    const asked = h.put.leg(new URLSearchParams({ CallUUID: randomUUID(), RequestUUID: request, To: '15550100142' }));
    await settle();
    confirm({ rang: true, request, number: PHONES.desk as string });
    expect(await asked).toContain('<GetDigits');
  });

  it('the same post twice, and a key pressed twice, change nothing', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    expect(await person.answers()).toBe(await person.answers());
    expect(await person.presses('1')).toBe(await person.presses('1'));
    expect(h.streamClosed()).toBe(1);
  });

  it('another key is asked again, and is never written down', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    expect(await person.presses('7')).toContain('Press 1 to take it');
    expect(await person.presses('1')).toContain('<Conference');
    expect(JSON.stringify(h.logged)).not.toContain('7');
    expect(h.logged.filter((one) => one.step === 'key').map((one) => one.key)).toEqual(['other', '1']);
  });

  it('a machine on the line gets no caller: only the key does', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    expect(await person.post({ Event: 'MachineDetection', Machine: 'true' })).toBe('');
    await h.wait(40_000);
    await person.hangsUp();
    expect(h.streamClosed()).toBe(0);
    expect(h.end()).toBe('nobody');
    expect(h.results).toEqual(['desk no']);
  });
});

describe('nobody takes the call', () => {
  it('passes to the next phone, after the last call has ended', async () => {
    const h = ringing({ phones: ['desk', 'studio'] });
    await settle();
    const first = h.person(0);
    await first.answers();
    expect(await first.presses('2')).toContain('<Hangup/>');
    expect(h.rung).toHaveLength(1);
    await first.hangsUp();
    expect(h.rung.map(({ target }) => target)).toEqual(['desk', 'studio']);
    const second = h.person(1);
    await second.answers();
    expect(await second.presses('1')).toContain('<Conference');
    expect(await first.presses('1')).toContain('not waiting any more');
    expect(h.results).toEqual(['desk no']);
  });

  it('a phone company that never says the phone stopped ringing does not hold the caller', async () => {
    const h = ringing();
    await h.wait(31_000);
    expect(h.end()).toBe('nobody');
    expect(h.ended).toEqual([`cancel ${h.rung[0]?.request}`, `hangup ${h.rung[0]?.request}`]);
  });

  it('says a word every 20 s, starts no phone late in the minute, and always comes back', async () => {
    const h = ringing({ phones: ['desk', 'studio', 'porch'] });
    await h.wait(RING_WINDOW_MS + 5000);
    expect(h.rung).toHaveLength(2);
    expect(h.end()).toBe('nobody');
    expect(h.said).toEqual([HOLD_LINES[0], HOLD_LINES[1], HOLD_LINES[0]].slice(0, h.said.length));
    expect(h.said.length).toBe(Math.floor(62_000 / WORD_EVERY_MS));
  });

  it('somebody who answered and says nothing is let go in the end', async () => {
    const h = ringing();
    await h.wait(24_000);
    const person = h.person(0);
    await person.answers();
    await h.wait(RING_STOP_MS - 24_000);
    expect(h.end()).toBe('nobody');
    expect(h.ended).toEqual([`hangup ${person.leg}`]);
    expect(await person.presses('1')).toContain('leaving a message');
  });

  it('a line that is full for a moment is tried again, then given up', async () => {
    const answers: RingStarted[] = [{ rang: false, why: 'line_full' }];
    let asked = 0;
    const h = ringing({
      ring: async () => {
        asked += 1;
        return answers.shift() ?? { rang: true, request: randomUUID(), number: PHONES.desk as string };
      },
    });
    await settle();
    await h.wait(1000);
    expect(asked).toBe(2);
    expect(h.end()).toBeUndefined();
    const full = ringing({ ring: async () => ({ rang: false, why: 'line_full' }) });
    await full.wait(4000);
    expect(full.end()).toBe('nobody');
  });

  it("the caller's own phone is not rung, and the next one is", async () => {
    const rung: string[] = [];
    const h = ringing({
      phones: ['desk', 'studio'],
      ring: async (target) => {
        rung.push(target);
        return target === 'desk'
          ? { rang: false, why: 'callers_own_phone' }
          : { rang: true, request: randomUUID(), number: PHONES[target] as string };
      },
    });
    await settle();
    expect(rung).toEqual(['desk', 'studio']);
    expect(h.end()).toBeUndefined();
  });
});

describe('the caller', () => {
  it('hangs up while a phone rings: it stops ringing', async () => {
    const h = ringing();
    await settle();
    h.put.callerLeft();
    await settle();
    expect(h.end()).toBe('caller_left');
    expect(h.ended).toHaveLength(2);
    expect(await h.person(0).answers()).toContain('The caller has gone');
  });

  it('hangs up while the request to ring is on its way: the phone is stopped as soon as it is known', async () => {
    let confirm!: (started: RingStarted) => void;
    const h = ringing({
      ring: () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    });
    h.put.callerLeft();
    await settle();
    expect(h.ended).toEqual([]);
    const request = randomUUID();
    confirm({ rang: true, request, number: PHONES.desk as string });
    await settle();
    expect(h.ended).toEqual([`cancel ${request}`, `hangup ${request}`]);
  });

  it('would rather leave a message', async () => {
    const h = ringing();
    await settle();
    h.put.callerSaid('Okay, thank you.');
    await settle();
    expect(h.end()).toBeUndefined();
    h.put.callerSaid('You know what, just take a message.');
    await settle();
    expect(h.end()).toBe('nobody');
    expect(h.ended).toHaveLength(2);
  });

  it.each([
    ['Never mind.', true],
    ['I can’t wait that long', true],
    ['Can I leave a message?', true],
    ['Sure, I will wait.', false],
    ['He has my message already.', false],
    ['No problem', false],
  ])('%s', (said, enough) => expect(hadEnough(said)).toBe(enough));

  it('is gone when the person pressed 1: the person is not left in an empty room', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    await person.presses('1');
    await h.wait(JOIN_MS);
    expect(h.end()).toBe('caller_left');
    expect(h.ended).toEqual([`hangup ${person.leg}`]);
    expect(h.results).toEqual(['desk no']);
  });
});

describe('the person goes again', () => {
  it('before the caller left the stream: the caller stays on it', async () => {
    let over!: () => void;
    const h = ringing({
      recording: new Promise((resolve) => {
        over = resolve;
      }),
    });
    await settle();
    const person = h.person(0);
    await person.answers();
    await person.presses('1');
    await person.hangsUp();
    over();
    await settle();
    expect(h.streamClosed()).toBe(0);
    expect(h.end()).toBe('nobody');
  });

  it('before the caller came into the room: the caller is not sent into it', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    await person.presses('1');
    await person.hangsUp();
    expect(h.put.callerArrives()).toBeUndefined();
    await settle();
    expect(h.end()).toBe('nobody');
  });

  it('right after: the caller comes out and is asked for a message; one who stays in is fetched', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    await person.presses('1');
    h.put.callerArrives();
    await h.wait(1000);
    await person.hangsUp();
    expect(h.moved).toEqual([]);
    await h.wait(SETTLED_MS);
    expect(h.moved).toEqual(['caller https://cardea.example/result']);
    expect(h.put.callerDone(false)).toBe(false);
    expect(h.results).toEqual(['desk no']);
  });

  it('after a talk: it was a talk', async () => {
    const h = ringing();
    await settle();
    const person = h.person(0);
    await person.answers();
    await person.presses('1');
    h.put.callerArrives();
    await h.wait(60_000);
    await person.hangsUp();
    await h.wait(3 * SETTLED_MS);
    expect(h.end()).toBe('joined');
    expect(h.results).toEqual(['desk yes']);
  });
});

it('a service that stops ends the ringing, but not a talk', async () => {
  const rings = ringing();
  await settle();
  expect(rings.put.stop()).toBe(false);
  expect(rings.ended).toHaveLength(2);
  const h = ringing();
  await settle();
  const person = h.person(0);
  await person.answers();
  await person.presses('1');
  h.put.callerArrives();
  await h.wait(SETTLED_MS);
  expect(h.put.stop()).toBe(true);
  expect(h.ended).toEqual([]);
});

it('a call that is not one of these is not answered for', async () => {
  const h = ringing();
  await settle();
  const other = new URLSearchParams({ CallUUID: randomUUID(), RequestUUID: randomUUID(), To: '15550100142' });
  expect(await h.put.leg(other)).toBeUndefined();
});

describe('the account holds no more calls (PANT-4256)', () => {
  it('tries until the window ends, says that no phone was rung, and does so only then', async () => {
    let tries = 0;
    const h = ringing({
      ring: async () => {
        tries += 1;
        return { rang: false, why: 'line_full' };
      },
    });
    await settle();
    expect(tries).toBe(1);
    await h.wait(RING_WINDOW_MS + 5_000);
    expect(tries).toBeGreaterThan(1);
    expect(h.end()).toBeDefined();
    expect(h.put.noLine()).toBe(true);
    expect(h.streamClosed()).toBe(0);
  });

  it('a phone that did ring and was not answered is not a full line', async () => {
    const h = ringing();
    await settle();
    await h.person(0).post({ Event: 'Hangup', CallStatus: 'no-answer', HangupCause: 'NO_ANSWER' });
    await h.wait(RING_WINDOW_MS + 5_000);
    expect(h.put.noLine()).toBe(false);
  });

  it('what the caller hears does not say that somebody could not take the call', () => {
    for (const books of [false, true]) {
      expect(noLineLine(books)).toMatch(/our phone line is full/);
      expect(noLineLine(books)).toMatch(/take a message/);
      expect(noLineLine(books)).not.toMatch(/could not take your call/);
    }
  });
});
