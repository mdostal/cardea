import { describe, expect, it } from 'vitest';
import type { LiveConversation } from '../../src/contracts/channel.js';
import { startTextSession } from '../../src/meetings/text-session.js';
import { createVoiceGate, type GatedTextMedia } from '../../src/meetings/voice-gate.js';
import {
  ARRIVAL_SETTLE_MS,
  asksToStart,
  COMING_WAIT_MS,
  EXPECTING_PAUSE_MS,
  EXPECTING_SETTLE_MS,
  EXPECTING_SILENCE_LINE,
  isShortNegativeToExpecting,
  welcomeRoom,
} from '../../src/meetings/welcome.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

async function room(expectedGuests = 2, waitForPeople = true) {
  let guests = 0;
  const joiner = scriptedJoiner({ media: 'text' });
  const join = joiner.join;
  joiner.join = async (req) => {
    const result = await join(req);
    if (result.state === 'joined' && result.media.kind === 'text') result.media.guests = () => guests;
    return result;
  };
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], { expectedGuests, waitForPeople });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'welcome' }, target: LINK_TARGET });
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  const advance = async (ms: number) => {
    rig.clock.elapse(ms);
    await settle();
  };
  return {
    run,
    media,
    rig,
    advance,
    /** The first into an empty room is greeted once their audio had time to connect. */
    async count(n: number) {
      const arriving = guests === 0 && n > 0;
      guests = n;
      media.signal(n ? 'participant_joined' : 'alone');
      await advance(1000);
      if (arriving) await advance(ARRIVAL_SETTLE_MS);
    },
  };
}

it('waits silently, ignores pre-disclosure speech and starts only on a spoken request', async () => {
  const { run, media, rig, count, advance } = await room();
  await advance(60000);
  expect(media.spoken).toEqual([]);
  media.holdSpeech = true;
  await count(1);
  expect(media.spoken[0]).toMatch(/take notes.*one more person.*waiting/);
  media.hear('start now');
  media.holdSpeech = false;
  media.release();
  await settle();
  media.chat('start now');
  media.hear("Don't start now");
  await advance(20000);
  expect(media.spoken).toHaveLength(1);
  media.hear("Example Desk, let's get started.");
  await settle();
  expect(media.spoken[1]).toContain('How can I help?');
  expect(rig.fake.modelCalls()).toBe(0);
  media.hear('Could you help me schedule an appointment?');
  await settle();
  expect(rig.fake.modelCalls()).toBe(1);
  await run.leave('operator');
  expect(rig.clock.pending()).toBe(0);
});

it('starts when the last invitee arrives', async () => {
  const { run, media, count } = await room();
  await count(1);
  await count(2);
  expect(media.spoken.at(-1)).toContain('take notes');
  expect(media.spoken.at(-1)).toContain('How can I help?');
  await run.leave('operator');
});

it('starts after two minutes from the greeting', async () => {
  const { run, media, count, advance } = await room();
  await count(1);
  await advance(118_000);
  expect(media.spoken).toHaveLength(1);
  await advance(2_000);
  expect(media.spoken[1]).toContain('How can I help?');
  await run.leave('operator');
});

it("waits for the first guest's audio to connect before it greets them (PANT-4924)", async () => {
  let guests = 0;
  const joiner = scriptedJoiner({ media: 'text' });
  const join = joiner.join;
  joiner.join = async (req) => {
    const result = await join(req);
    if (result.state === 'joined' && result.media.kind === 'text') result.media.guests = () => guests;
    return result;
  };
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], { expectedGuests: 1 });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'settle' }, target: LINK_TARGET });
  await settle();
  const media = joiner.media[0] as ScriptedTextMedia;
  guests = 1;
  media.signal('participant_joined');
  // Seen at the next look at the room; the settle starts from there.
  rig.clock.elapse(1000);
  await settle();
  rig.clock.elapse(ARRIVAL_SETTLE_MS - 100);
  await settle();
  expect(media.spoken).toEqual([]);
  rig.clock.elapse(100);
  await settle();
  expect(media.spoken[0]).toContain('expecting anyone else to join?');
  await run.leave('operator');
});

it('cancels the wait on departure and leaves an empty room silently', async () => {
  const { run, media, count, advance, rig } = await room();
  await count(1);
  await count(0);
  await advance(121000);
  await run.leave('operator');
  expect(media.spoken).toHaveLength(1);
  expect(rig.clock.pending()).toBe(0);
});

it('greets the only guest immediately, handles short or clipped negatives without calling the model, and supports opting out', async () => {
  const { run, media, rig, count } = await room(1);
  await count(1);
  expect(media.spoken[0]).toContain('Are we expecting anyone else to join?');
  expect(media.spoken[0]).not.toContain('How can I help?');
  expect(media.spoken).toHaveLength(1);
  media.hear('Nope, that should be it.');
  await settle();
  expect(media.spoken).toHaveLength(2);
  expect(media.spoken[1]).toContain('how can I help today?');
  expect(rig.fake.modelCalls()).toBe(0);
  await run.leave('operator');

  const clipped = await room(1);
  await clipped.count(1);
  clipped.media.hear('No, that should be a');
  await settle();
  expect(clipped.media.spoken).toHaveLength(2);
  expect(clipped.media.spoken[1]).toContain('how can I help today?');
  expect(clipped.rig.fake.modelCalls()).toBe(0);
  await clipped.run.leave('operator');

  const clippedTwo = await room(1);
  await clippedTwo.count(1);
  clippedTwo.media.hear('No, nobody el');
  await settle();
  expect(clippedTwo.media.spoken).toHaveLength(2);
  expect(clippedTwo.media.spoken[1]).toContain('how can I help today?');
  expect(clippedTwo.rig.fake.modelCalls()).toBe(0);
  await clippedTwo.run.leave('operator');

  const off = await room(2, false);
  expect(off.media.spoken[0]).toContain('How can I help?');
  await off.run.leave('operator');
});

it('ignores filler-only utterances after asking if anyone else is expected and still handles the real reply', async () => {
  const { run, media, rig, count } = await room(1);
  await count(1);
  media.hear('um');
  media.hear('uh...');
  await settle();
  expect(media.spoken).toHaveLength(1);
  expect(rig.fake.modelCalls()).toBe(0);
  media.hear('Nope, that should be it.');
  await settle();
  expect(media.spoken).toHaveLength(2);
  expect(media.spoken[1]).toContain('how can I help today?');
  expect(rig.fake.modelCalls()).toBe(0);
  await run.leave('operator');
});

it('acknowledges when the only guest says they are expecting someone else and accepts a later start request', async () => {
  const { run, media, rig, count } = await room(1);
  await count(1);
  media.hear('yes, waiting on one more');
  await settle();
  expect(media.spoken).toHaveLength(2);
  expect(media.spoken[1]).toContain('take your time');
  expect(rig.fake.modelCalls()).toBe(0);
  media.hear('Okay, go ahead and start now');
  await settle();
  expect(media.spoken).toHaveLength(3);
  expect(media.spoken[2]).toContain('how can I help today?');
  expect(rig.fake.modelCalls()).toBe(0);
  await run.leave('operator');
});

it('waits when expecting another guest is phrased with contractions, without stalling on a pitch', async () => {
  for (const waiting of [
    "He's joining in a second",
    "She's on her way",
    "They're coming right now",
    "He'll be right here",
    "My colleague's joining",
  ]) {
    const { run, media, rig, count } = await room(1);
    await count(1);
    media.hear(waiting);
    await settle();
    expect(media.spoken, waiting).toHaveLength(2);
    expect(media.spoken[1], waiting).toContain('take your time');
    expect(rig.fake.modelCalls(), waiting).toBe(0);
    await run.leave('operator');
  }

  const { run, media, rig, count } = await room(1);
  await count(1);
  const pitch = "Yes, I'm calling from Example Co about engineering talent.";
  media.hear(pitch);
  await settle();
  expect(media.spoken.join(' ')).not.toContain('take your time');
  expect(rig.fake.modelCalls()).toBe(1);
  expect(JSON.stringify(rig.fake.conversations[0]?.modelCalls[0])).toContain(pitch);
  await run.leave('operator');
});

it('forwards a substantive pitch straight to the model without re-asking how to help', async () => {
  const { run, media, rig, count } = await room(1);
  await count(1);
  media.hear("No, just me — we're calling from Example Co about co-delivery");
  await settle();
  expect(rig.fake.modelCalls()).toBe(1);
  expect(JSON.stringify(rig.fake.conversations[0]?.modelCalls[0])).toContain('Example Co about co-delivery');
  expect(media.spoken.join(' ')).not.toContain('how can I help today?');
  expect(media.spoken.at(-1)).toBe('Noted.');
  await run.leave('operator');
});

it('also accepts clipped negatives during the two-minute wait for missing invitees', async () => {
  const { run, media, rig, count } = await room(2);
  await count(1);
  expect(media.spoken[0]).toMatch(/one more person.*waiting/);
  media.hear('No, that should be a');
  await settle();
  expect(media.spoken[1]).toContain('How can I help?');
  expect(rig.fake.modelCalls()).toBe(0);
  await run.leave('operator');
});

describe('asksToStart and isShortNegativeToExpecting', () => {
  it('accepts short negative confirmations and STT-clipped tails', () => {
    for (const phrase of [
      'No',
      'Nope, that should be it.',
      'Nah, just me',
      'No, that should be a',
      'No, nobody el',
      'Example Desk, no, just me',
    ]) {
      expect(isShortNegativeToExpecting(phrase, 'Example Desk'), phrase).toBe(true);
    }
    expect(asksToStart('Nope, that should be it.', 'Example Desk')).toBe(true);
    expect(asksToStart('Nah, just me', 'Example Desk')).toBe(true);
  });

  it('rejects substantive pitches and topic introductions so they reach onFirstTurn', () => {
    for (const pitch of [
      "No, just me — we're calling from Example Co about co-delivery",
      'No, just me, we build mobile apps',
      'No, about billing',
      'No, we want to talk about our audit',
    ]) {
      expect(asksToStart(pitch, 'Example Desk'), pitch).toBe(false);
      expect(isShortNegativeToExpecting(pitch, 'Example Desk'), pitch).toBe(false);
    }
  });
});

it('does not stall on normal opening remarks mentioning joining or few minutes', async () => {
  for (const remark of [
    'Thanks for joining! We wanted to discuss your audit suite.',
    "Hi, we're looking at joining your advisory collective.",
    'I only have a few minutes, so let me jump right in.',
  ]) {
    const { run, media, rig, count } = await room(1);
    await count(1);
    media.hear(remark);
    await settle();
    expect(media.spoken.join(' '), remark).not.toContain('take your time');
    expect(rig.fake.modelCalls(), remark).toBe(1);
    expect(JSON.stringify(rig.fake.conversations[0]?.modelCalls[0]), remark).toContain(remark);
    await run.leave('operator');
  }
});

it('preserves empty purpose when asks() is false and does not fabricate how can I help', async () => {
  let listensNow = false;
  const spoken: string[] = [];
  const listeners: Array<(u: { text: string; speaker?: string; kind?: 'speech' | 'chat' }) => void> = [];
  const gate = createVoiceGate(() => listensNow);
  const rawMedia = {
    kind: 'text' as const,
    onUtterance(cb: (u: { text: string; speaker?: string; kind?: 'speech' | 'chat' }) => void) {
      listeners.push(cb);
    },
    onState() {},
    async speak(text: string) {
      spoken.push(text);
    },
    interrupt() {},
    async close() {},
  };
  const gated = gate.around(rawMedia) as GatedTextMedia;
  const handles = new Map<number, () => void>();
  let next = 1;
  const timers = {
    setInterval(fn: () => void) {
      const id = next++;
      handles.set(id, fn);
      return id;
    },
    clearInterval(id: unknown) {
      handles.delete(id as number);
    },
  };
  const ac = new AbortController();
  const conv = {
    sessionId: 's-empty-purpose',
    signal: ac.signal,
    async *handler() {},
    tick: () => undefined,
    outcome: () => undefined,
    finish: async () => ({ kind: 'ended', reason: 'completed', recordedAt: '2026-01-01T00:00:00.000Z' }),
  } as unknown as LiveConversation;
  const session = startTextSession({
    media: gated,
    conversation: conv,
    contact: { contactId: 'c1', assurance: 'claimed' },
    timers,
    welcome: {
      guests: () => 1,
      expected: 1,
      name: 'Example Desk',
      asks: () => !listensNow,
      lines: () =>
        listensNow
          ? { notice: 'I am Example Desk taking notes.', purpose: '' }
          : { notice: 'I am Example Desk.', purpose: 'How can I help?' },
      greeted() {},
      started() {},
    },
    onlyListens: () => listensNow,
  });
  await settle(10);
  listensNow = true;
  gate.changed();
  for (const cb of listeners) cb({ text: 'Nope, that should be it.', speaker: 'Guest' });
  await settle(10);
  await session.end({ by: 'operator_ended' });
  expect(spoken).toHaveLength(1);
  expect(spoken.join(' ')).not.toContain('how can I help today?');
});

it('handles hearCommand once without double-enqueuing right after welcome', async () => {
  const received: string[] = [];
  const listeners: Array<(u: { text: string; speaker?: string; kind?: 'speech' | 'chat' }) => void> = [];
  const media = {
    kind: 'text' as const,
    onUtterance(cb: (u: { text: string; speaker?: string; kind?: 'speech' | 'chat' }) => void) {
      listeners.push(cb);
    },
    onState() {},
    async speak() {},
    interrupt() {},
    async close() {},
  };
  const handles = new Map<number, () => void>();
  let next = 1;
  const timers = {
    setInterval(fn: () => void) {
      const id = next++;
      handles.set(id, fn);
      return id;
    },
    clearInterval(id: unknown) {
      handles.delete(id as number);
    },
  };
  const ac = new AbortController();
  const conv = {
    sessionId: 's-dedup',
    signal: ac.signal,
    async *handler(turn: { parts: readonly { type: string; text?: string }[] }) {
      received.push(turn.parts.map((p) => p.text ?? '').join(''));
    },
    tick: () => undefined,
    outcome: () => undefined,
    finish: async () => ({ kind: 'ended', reason: 'completed', recordedAt: '2026-01-01T00:00:00.000Z' }),
  } as unknown as LiveConversation;
  const session = startTextSession({
    media,
    conversation: conv,
    contact: { contactId: 'c1', assurance: 'claimed' },
    timers,
    welcome: {
      guests: () => 1,
      expected: 1,
      name: 'Example Desk',
      asks: () => true,
      lines: () => ({ notice: 'Hi.', purpose: 'How can I help?' }),
      greeted() {},
      started() {},
    },
    hearCommand: (text) => /real person/i.test(text),
    onlyListens: () => false,
  });
  await settle(10);
  for (const cb of listeners) cb({ text: 'Example Desk, are you a real person?', speaker: 'Guest' });
  await settle(20);
  await session.end({ by: 'operator_ended' });
  expect(received).toEqual(['Example Desk, are you a real person?']);
});

it('returns immediately from welcomeRoom when all expected guests are present (e.g. LiveKit attach)', async () => {
  const spoken: string[] = [];
  const handles = new Map<number, () => void>();
  let next = 1;
  const timers = {
    setInterval(fn: () => void) {
      const id = next++;
      handles.set(id, fn);
      return id;
    },
    clearInterval(id: unknown) {
      handles.delete(id as number);
    },
  };
  const ac = new AbortController();
  const conv = {
    sessionId: 's-immediate',
    signal: ac.signal,
    async *handler() {},
    tick: () => undefined,
    outcome: () => undefined,
    finish: async () => ({ kind: 'ended', reason: 'completed', recordedAt: '2026-01-01T00:00:00.000Z' }),
  } as unknown as LiveConversation;
  let started = false;
  const ready = await welcomeRoom(
    {
      guests: () => 1,
      expected: 1,
      name: 'Example Desk',
      asks: () => true,
      lines: () => ({ notice: 'Hi.', purpose: 'How can I help?' }),
      greeted() {},
      started() {
        started = true;
      },
    },
    timers,
    ac.signal,
    { onUtterance: () => undefined },
    conv,
    { contactId: 'c1', assurance: 'claimed' },
    async (line) => {
      spoken.push(line);
    },
  );
  expect(ready).toBe(true);
  expect(started).toBe(true);
  expect(spoken).toEqual(['Hi. Are we expecting anyone else to join?']);
});

describe('the pause after asking who else is coming (PANT-4924)', () => {
  it('after 30 seconds of quiet it says it takes that as nobody, then asks how it can help', async () => {
    const { run, media, rig, count, advance } = await room(1);
    await count(1);
    expect(media.spoken).toHaveLength(1);
    await advance(EXPECTING_SETTLE_MS + EXPECTING_PAUSE_MS - 2_000);
    expect(media.spoken).toHaveLength(1);
    await advance(2_000);
    expect(media.spoken.slice(1)).toEqual([EXPECTING_SILENCE_LINE, 'So, how can I help today?']);
    expect(rig.fake.modelCalls()).toBe(0);
    await advance(COMING_WAIT_MS);
    expect(media.spoken).toHaveLength(3);
    await run.leave('operator');
    expect(rig.clock.pending()).toBe(0);
  });

  it('an answer before the 30 seconds are up ends the pause', async () => {
    const { run, media, count, advance } = await room(1);
    await count(1);
    await advance(10_000);
    media.hear('No, just me.');
    await settle();
    expect(media.spoken.slice(1)).toEqual(['So, how can I help today?']);
    await advance(EXPECTING_PAUSE_MS);
    expect(media.spoken).toHaveLength(2);
    expect(media.spoken.join(' ')).not.toContain("didn't hear anything");
    await run.leave('operator');
  });

  it('somebody on the way is waited for up to two minutes, then it asks how it can help', async () => {
    const { run, media, rig, count, advance } = await room(1);
    await count(1);
    media.hear('Yes, my colleague is joining');
    await settle();
    expect(media.spoken[1]).toContain('take your time');
    await advance(EXPECTING_PAUSE_MS + EXPECTING_SETTLE_MS);
    expect(media.spoken).toHaveLength(2);
    await advance(COMING_WAIT_MS - EXPECTING_PAUSE_MS - EXPECTING_SETTLE_MS - 2_000);
    expect(media.spoken).toHaveLength(2);
    await advance(2_000);
    expect(media.spoken[2]).toBe('So, how can I help today?');
    expect(rig.fake.modelCalls()).toBe(0);
    await run.leave('operator');
  });

  it('what the first guest says while it gives them time to arrive is their opening, not lost', async () => {
    const { run, media, rig, count, advance } = await room(1);
    const arriving = count(1);
    media.hear('Example Desk, can we book a time next week?');
    await arriving;
    expect(media.spoken[0]).toContain('expecting anyone else to join?');
    expect(rig.fake.modelCalls()).toBe(1);
    await advance(EXPECTING_SETTLE_MS + EXPECTING_PAUSE_MS);
    expect(media.spoken.join(' ')).not.toContain("didn't hear anything");
    await run.leave('operator');
  });

  it('the person they waited for arriving is told what is kept, then asked how it can help', async () => {
    const { run, media, count } = await room(1);
    await count(1);
    media.hear("She's on her way");
    await settle();
    await count(2);
    expect(media.spoken).toHaveLength(3);
    expect(media.spoken[2]).toContain('take notes');
    expect(media.spoken[2]).toContain('how can I help today?');
    await run.leave('operator');
  });
});

it('listens before it welcomes, so an answer to the welcome is heard and not only read (PANT-4924)', async () => {
  const order: string[] = [];
  const media = {
    kind: 'text' as const,
    onUtterance() {},
    onState() {},
    listen() {
      order.push('listen');
    },
    async speak(text: string) {
      order.push(text);
    },
    interrupt() {},
    async close() {},
  };
  const timers = { setInterval: () => 0, clearInterval() {} };
  const ac = new AbortController();
  const conv = {
    sessionId: 's-listen-first',
    signal: ac.signal,
    async *handler() {},
    tick: () => undefined,
    outcome: () => undefined,
    finish: async () => ({ kind: 'ended', reason: 'completed', recordedAt: '2026-01-01T00:00:00.000Z' }),
  } as unknown as LiveConversation;
  const session = startTextSession({
    media,
    conversation: conv,
    contact: { contactId: 'c1', assurance: 'claimed' },
    timers,
    welcome: {
      guests: () => 1,
      expected: 1,
      name: 'Example Desk',
      asks: () => true,
      lines: () => ({ notice: 'Hi.', purpose: 'How can I help?' }),
      greeted() {},
      started() {},
    },
  });
  await session.announced;
  await settle(10);
  await session.end({ by: 'operator_ended' });
  expect(order).toEqual(['listen', 'Hi. Are we expecting anyone else to join?']);
});
