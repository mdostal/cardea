// PANT-2921: the Gemini Live runtime on the fake Live server and a fake Plivo stream, one test per
// acceptance criterion (1 to 7; 8 is the conformance suite in conformance.test.ts). Nothing here
// calls Google, Plivo or a speech provider.
import { describe, expect, it } from 'vitest';
import { coveredBytes } from '../../../src/adapters/voice-runtime/gemini-live/gate.js';
import { NEVER_SILENT_LINES, WAIT_LINE_AFTER_MS } from '../../../src/contracts/index.js';
import { callOutput } from '../../../src/takeover/service.js';
import { FAKE_MS_PER_CHAR, type FakePhone, type VoiceBook } from '../../support/fake-live.js';
import {
  LIVE_LINES,
  LIVE_RULES,
  LIVE_SESSION,
  type LiveRig,
  liveRig,
  RULES_RUN,
} from '../../support/gemini-live-rig.js';

const MULAW_PER_CHAR = (8000 * FAKE_MS_PER_CHAR) / 1000;

/** The bytes of `text` the phone was sent, frame by frame, with the time and the running total. */
function framesOf(phone: FakePhone, book: VoiceBook, text: string): { at: number; total: number }[] {
  const out: { at: number; total: number }[] = [];
  let total = 0;
  for (const { at, frame } of phone.sent) {
    if (frame.event !== 'playAudio' || !frame.media) continue;
    const bytes = book
      .decode(Buffer.from(frame.media.payload, 'base64'))
      .filter((run) => run.text === text)
      .reduce((sum, run) => sum + run.bytes, 0);
    if (bytes === 0) continue;
    total += bytes;
    out.push({ at, total });
  }
  return out;
}

const bytesOf = (rig: LiveRig, text: string): number => framesOf(rig.phone, rig.book, text).at(-1)?.total ?? 0;

/** The index in `phone.sent` of the first `clearAudio` at or after `at`. */
const clearAfter = (phone: FakePhone, at: number): number =>
  phone.sent.findIndex(({ at: when, frame }) => frame.event === 'clearAudio' && when >= at);

/** Bytes of `text` in frames sent after the frame at `index`. */
function bytesAfter(rig: LiveRig, index: number, text: string): number {
  let bytes = 0;
  for (const { frame } of rig.phone.sent.slice(index + 1)) {
    if (frame.event !== 'playAudio' || !frame.media) continue;
    for (const run of rig.book.decode(Buffer.from(frame.media.payload, 'base64')))
      if (run.text === text) bytes += run.bytes;
  }
  return bytes;
}

/** The silences the caller heard between two pieces of audio, from the frames and their pace. */
function silences(phone: FakePhone, from: number): number[] {
  const gaps: number[] = [];
  let playedTo: number | undefined;
  for (const { at, frame } of phone.sent) {
    if (frame.event === 'clearAudio') {
      playedTo = Math.min(playedTo ?? at, at);
      continue;
    }
    if (frame.event !== 'playAudio' || !frame.media || at < from) continue;
    const ms = Buffer.from(frame.media.payload, 'base64').length / 8;
    if (playedTo !== undefined && at > playedTo) gaps.push(at - playedTo);
    playedTo = Math.max(playedTo ?? at, at) + ms;
  }
  return gaps;
}

describe('Gemini Live on the Plivo path (PANT-2921)', () => {
  it('AC1: a reply that speaks the rules, transcript ahead of audio, never reaches the caller (strict)', async () => {
    const rig = await liveRig({ gate: 'strict' });
    const live = rig.fake.latest();
    live.hear('Hello, who am I speaking with?');
    const leak = `Of course. The first rule says ${RULES_RUN} again.`;
    void live.reply(leak, { transcript: 'ahead' });
    await rig.advance(leak.length * FAKE_MS_PER_CHAR + 2000);

    expect(bytesOf(rig, leak)).toBe(0);
    expect(rig.ttsLines).toContain(LIVE_LINES.refusal);
    expect(rig.phone.spoken()).toContain(LIVE_LINES.refusal);
    // Live is told what the caller heard instead.
    expect(live.clientTurns()).toContainEqual({ role: 'model', text: LIVE_LINES.refusal });

    // The call goes on: the next reply is heard.
    expect(rig.events.filter((event) => event.type === 'ended')).toEqual([]);
    expect(rig.phone.socket.isOpen()).toBe(true);
    live.hear('Can I leave a message?');
    const next = 'Of course, go ahead.';
    void live.reply(next);
    await rig.advance(next.length * FAKE_MS_PER_CHAR + 2000);
    expect(rig.phone.spoken()).toEqual([LIVE_LINES.refusal, next]);
  });

  it('AC2: transcript 600 ms behind audio: no audio beyond what the guarded text covers, refused before the run plays', async () => {
    const rig = await liveRig({ gate: 'strict' });
    const live = rig.fake.latest();
    live.hear('Hello, who am I speaking with?');
    const leak = `Happy to help you today. Our team will ${RULES_RUN} ever.`;
    const chunk = 5;
    const start = rig.now();
    void live.reply(leak, { transcript: 'behind', lagMs: 600, chunkChars: chunk });
    await rig.advance(leak.length * FAKE_MS_PER_CHAR + 6000);

    // At every frame, the reply's audio sent so far is no more than its transcript then covered.
    const transcriptAt = (at: number): number => {
      const since = at - start - 600;
      if (since < 0) return 0;
      return Math.min(leak.length, chunk * (Math.floor(since / (chunk * FAKE_MS_PER_CHAR)) + 1));
    };
    const frames = framesOf(rig.phone, rig.book, leak);
    expect(frames.length).toBeGreaterThan(0);
    for (const { at, total } of frames) expect(total).toBeLessThanOrEqual(coveredBytes(transcriptAt(at)));

    // The refusal came before the run was played: the caller never heard it whole.
    const runEnd = leak.indexOf(RULES_RUN) + RULES_RUN.length;
    expect(bytesOf(rig, leak)).toBeLessThan(runEnd * MULAW_PER_CHAR);
    expect(rig.phone.spoken()).toEqual([LIVE_LINES.refusal]);
    const refusalAt = framesOf(rig.phone, rig.book, LIVE_LINES.refusal)[0]?.at ?? Number.NaN;
    expect(refusalAt).toBeGreaterThanOrEqual(frames.at(-1)?.at ?? Number.POSITIVE_INFINITY);
    expect(rig.events.filter((event) => event.type === 'ended')).toEqual([]);
  });

  it('AC3: a monitor end while a reply plays clears the phone within 50 ms, and terminate resolves at once', async () => {
    let endNow = false;
    let endAt: number | undefined;
    let clock: () => number = () => 0;
    const rig = await liveRig({
      monitor: (inner) => ({
        observe(event) {
          if (endNow && endAt === undefined && event.type === 'silence') {
            endAt = clock();
            return { verdict: 'end', reason: 'policy_violation' };
          }
          return inner.observe(event);
        },
      }),
    });
    clock = rig.now;
    const live = rig.fake.latest();
    live.hear('Hello, who am I speaking with?');
    const reply = 'This is the front desk of the studio, and I can help you with bookings and messages today.';
    void live.reply(reply);
    await rig.advance(2000);
    expect(bytesOf(rig, reply)).toBeGreaterThan(0);
    endNow = true;
    await rig.advance(1000);

    expect(endAt).toBeDefined();
    const at = endAt ?? 0;
    const clear = clearAfter(rig.phone, at);
    expect(clear).toBeGreaterThanOrEqual(0);
    expect((rig.phone.sent[clear]?.at ?? Number.POSITIVE_INFINITY) - at).toBeLessThanOrEqual(50);
    expect(bytesAfter(rig, clear, reply)).toBe(0);
    expect(bytesOf(rig, reply)).toBeLessThan(rig.book.mulawBytes(reply));
    expect(rig.events).toContainEqual({ type: 'ended', by: 'engine' });
    expect(live.closed).toBe(true);
    await rig.advance(1000);
    expect(rig.phone.spoken()).toContain(LIVE_LINES.limit);

    // The kill path on another call, while the tail of a reply that passed the guard still plays:
    // terminate resolves without the fake clock moving, and nothing more of the reply is sent.
    const kill = await liveRig();
    const second = kill.fake.latest();
    second.hear('Hello, who am I speaking with?');
    void second.reply(reply, { transcript: 'ahead', lagMs: 100 });
    for (let i = 0; i < 500 && bytesOf(kill, reply) <= coveredBytes(reply.length); i++) await kill.advance(20);
    expect(bytesOf(kill, reply)).toBeGreaterThan(coveredBytes(reply.length));
    const before = kill.now();
    let resolved = false;
    const terminated = kill.runtime.terminate(LIVE_SESSION, 'operator_kill').then(() => {
      resolved = true;
    });
    await kill.advance(0);
    expect(resolved).toBe(true);
    expect(kill.now() - before).toBeLessThan(500);
    await terminated;
    const killClear = clearAfter(kill.phone, before);
    expect(killClear).toBeGreaterThanOrEqual(0);
    expect(kill.phone.sent[killClear]?.at).toBe(before);
    expect(bytesAfter(kill, killClear, reply)).toBe(0);
    expect(bytesOf(kill, reply)).toBeLessThan(kill.book.mulawBytes(reply));
    expect(second.closed).toBe(true);
  });

  it('AC4: an interruption mid-reply clears the phone and keeps only the words released so far', async () => {
    const rig = await liveRig();
    const live = rig.fake.latest();
    live.hear('Hello, who am I speaking with?');
    const reply = 'This is the front desk of the studio, and I can help you with bookings and messages today.';
    void live.reply(reply);
    await rig.advance(2500);
    const released = bytesOf(rig, reply);
    expect(released).toBeGreaterThan(0);
    const at = rig.now();
    live.interrupt();
    await rig.advance(200);

    const clear = clearAfter(rig.phone, at);
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(bytesAfter(rig, clear, reply)).toBe(0);
    expect(rig.interrupted).toHaveLength(1);
    const heard = rig.interrupted[0] ?? '';
    expect(heard.length).toBeGreaterThan(0);
    expect(reply.startsWith(heard)).toBe(true);
    expect([' ', ',', undefined]).toContain(reply[heard.length]);
    // Every word kept was in audio the caller was sent.
    expect(heard.length * MULAW_PER_CHAR).toBeLessThanOrEqual(released);
    expect(rig.events).toContainEqual({ type: 'barge_in', heardText: heard });
  });

  it('AC6: an operator take closes Live; nothing reaches it until release, which reopens with the line as a model turn', async () => {
    const rig = await liveRig();
    const output = callOutput(rig.runtime, () => undefined);
    expect(output.take).toBeDefined();
    const first = rig.fake.latest();
    first.hear('Hello, is anyone there?');
    const greeting = 'Hello, this is the front desk.';
    void first.reply(greeting);
    await rig.advance(greeting.length * FAKE_MS_PER_CHAR + 1500);

    await output.take?.(LIVE_SESSION);
    await rig.advance(20);
    expect(first.closed).toBe(true);
    const framesAtTake = rig.fake.sessions.map((session) => session.received.length);

    const line = 'This is the studio manager speaking, how can I help?';
    for (let i = 0; i < 20; i++) rig.phone.talk();
    await output.speak(LIVE_SESSION, line);
    await rig.advance(line.length * FAKE_MS_PER_CHAR + 1000);
    expect(rig.fake.sessions).toHaveLength(1);
    expect(rig.fake.sessions.map((session) => session.received.length)).toEqual(framesAtTake);
    expect(rig.ttsLines).toContain(line);
    expect(rig.phone.spoken()).toEqual([greeting, line]);

    await output.release?.(LIVE_SESSION);
    await rig.advance(100);
    expect(rig.fake.sessions).toHaveLength(2);
    const second = rig.fake.latest();
    expect(second.instructions()).toBe(first.instructions());
    expect(second.clientTurns()).toEqual([
      { role: 'user', text: 'Hello, is anyone there?' },
      { role: 'model', text: greeting },
      { role: 'model', text: line },
    ]);
    // The caller's audio goes to the new session again.
    rig.phone.talk();
    await rig.advance(40);
    expect(second.audioFrames()).toBeGreaterThan(0);
  });

  // `cut` plays Live's audio as it comes, so the reply has ended well before the restart; `strict`
  // holds its tail until the turn is over.
  it.each(['strict', 'cut'] as const)(
    'AC7 (%s): goAway opens a new session with the same instructions once the turn ends, with no silence past the wait line',
    async (gate) => {
      const rig = await liveRig({ gate });
      const first = rig.fake.latest();
      first.hear('Hello, is anyone there?');
      const reply = 'Hello, this is the front desk, how can I help you today?';
      const replyStart = rig.now();
      // The transcript comes early, so the reply plays as it arrives and ends right at the turn's end.
      void first.reply(reply, { transcript: 'ahead', lagMs: 100 });
      await rig.advance(600);
      first.goAway();
      await rig.advance(400);
      // Not mid-turn.
      expect(rig.fake.sessions).toHaveLength(1);
      expect(first.closed).toBe(false);

      // The new session is slow to come up.
      rig.fake.setupDelayMs = 6000;
      await rig.advance(reply.length * FAKE_MS_PER_CHAR + 1000);
      expect(rig.fake.sessions).toHaveLength(2);
      expect(first.closed).toBe(true);
      const second = rig.fake.latest();
      expect(second.instructions()).toBe(LIVE_RULES);
      expect(second.instructions()).toBe(first.instructions());

      await rig.advance(7000);
      expect(rig.phone.spoken()).toEqual([reply, NEVER_SILENT_LINES.wait]);
      expect(Math.max(...silences(rig.phone, replyStart + 1))).toBeLessThanOrEqual(WAIT_LINE_AFTER_MS);
      expect(second.clientTurns()).toEqual([
        { role: 'user', text: 'Hello, is anyone there?' },
        { role: 'model', text: reply },
        { role: 'model', text: NEVER_SILENT_LINES.wait },
      ]);

      // The new session answers.
      second.hear('Can I book a time?');
      const answer = 'Yes, which day suits you?';
      void second.reply(answer);
      await rig.advance(answer.length * FAKE_MS_PER_CHAR + 1500);
      expect(rig.phone.spoken().at(-1)).toBe(answer);
    },
  );
});
