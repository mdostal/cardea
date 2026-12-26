// s24-listening-gate, S24.10 to S24.13 (proposed D125 (1)): every step of the call screen runs only while Cardea is
// announced and listening in the meeting. The meeting states and the chat lines go through a real event bus; the
// steps are stand-ins that ask the gate, as the points, ask and lookup stories will. Invented meetings only.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import {
  type MeetingChatEvent,
  type MeetingStateData,
  SCREEN_STEPS,
  type ScreenStateEvent,
  type ScreenStep,
  untrustedText,
} from '../../src/events/types.js';
import { createScreenGate, type ScreenGate } from '../../src/screen/gate.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';

const MEETING = 'mtg_gate';

function setup(options: { askAfterStop?: boolean } = {}) {
  let now = Date.parse('2026-01-01T10:00:00.000Z');
  const bus = createEventBus({ clock: { now: () => now } });
  const gate = createScreenGate(bus, options);
  gate.watch(SLUG);
  const screens: ScreenStateEvent[] = [];
  bus.subscribeScreen({ scopeId: SLUG }, (event) => {
    if (event.type === 'screen.state') screens.push(event);
  });
  const lines: MeetingChatEvent[] = [];
  bus.subscribeChat({ scopeId: SLUG }, (event) => lines.push(event));
  const state = (data: MeetingStateData, meetingId = MEETING) =>
    bus.publishMeeting({ scopeId: SLUG, meetingId, type: 'meeting.state', data });
  const say = (text: string) =>
    bus.publishChat({
      scopeId: SLUG,
      meetingId: MEETING,
      type: 'meeting.chat',
      data: { sentAtMs: now },
      untrusted: { author: untrustedText('Guest Example', 'party'), text: untrustedText(text, 'party') },
    });
  // The stand-in steps: each asks the gate before it hears or writes anything, and counts what it ran.
  const ran: Record<ScreenStep, number> = { points: 0, ask: 0, lookup: 0 };
  const tick = (meetingId = MEETING) => {
    for (const step of SCREEN_STEPS) if (gate.may(SLUG, meetingId, step)) ran[step] += 1;
  };
  const elapse = (ms: number) => {
    now += ms;
  };
  return { bus, gate, screens, lines, state, say, ran, tick, elapse, at: () => now };
}

let gates: ScreenGate[] = [];
afterEach(() => {
  for (const gate of gates) gate.close();
  gates = [];
});
const open = (options?: { askAfterStop?: boolean }) => {
  const h = setup(options);
  gates.push(h.gate);
  return h;
};

describe('the screen runs only where Cardea is announced and listening (S24.10)', () => {
  it('runs no step before Cardea is in the call, and says why', () => {
    const h = open();
    h.state({ state: 'joining' });
    h.state({ state: 'waiting' });
    h.tick();
    expect(h.ran).toEqual({ points: 0, ask: 0, lookup: 0 });
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'stopped', reason: 'not_in_call' });
    expect(h.gate.mayAnswer(SLUG, MEETING)).toBe(false);
    expect(h.screens.map((event) => event.data)).toEqual(
      SCREEN_STEPS.map((step) => ({ step, state: 'stopped', reason: 'not_in_call' })),
    );
    expect(h.screens.every((event) => event.audience === 'operator_only')).toBe(true);
  });

  it('runs every step while the assistant sits in or Cardea hosts, and stops them when it leaves', () => {
    const h = open();
    h.state({ state: 'sitting_in' });
    h.tick();
    expect(h.ran).toEqual({ points: 1, ask: 1, lookup: 1 });
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'listening', via: 'sitting_in' });
    // A hearing banner changes nothing: the seat is still announced.
    h.state({ state: 'hearing_lost', reason: 'captions_off' });
    expect(h.gate.may(SLUG, MEETING, 'points')).toBe(true);

    h.state({ state: 'in_meeting' }, 'mtg_hosted');
    expect(h.gate.listening(SLUG, 'mtg_hosted')).toEqual({ state: 'listening', via: 'hosting' });

    h.state({ state: 'left', reason: 'scheduled_end' });
    h.tick();
    expect(h.ran).toEqual({ points: 1, ask: 1, lookup: 1 });
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'stopped', reason: 'ended' });
    // What was heard while it listened may still be asked about.
    expect(h.gate.mayAnswer(SLUG, MEETING)).toBe(true);
  });

  it('a sit-in that could not stay leaves the gate closed with not_in_call', () => {
    const h = open();
    h.state({ state: 'listening_stopped', reason: 'no_inside_role' });
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'stopped', reason: 'not_in_call' });
  });

  it('local capture with its notice opens it, and only for its meeting', () => {
    const h = open();
    h.gate.capture(SLUG, MEETING, true);
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'listening', via: 'capture' });
    expect(h.gate.may(SLUG, 'mtg_other', 'points')).toBe(false);
    h.gate.capture(SLUG, MEETING, false, 'done');
    expect(h.gate.listening(SLUG, MEETING)).toEqual({ state: 'stopped', reason: 'not_in_call' });
  });

  it('another receptionist never sees the state, and the same state twice publishes once', () => {
    const h = open();
    const other: ScreenStateEvent[] = [];
    h.bus.subscribeScreen({ scopeId: 'other-desk' }, (event) => {
      if (event.type === 'screen.state') other.push(event);
    });
    h.state({ state: 'sitting_in' });
    h.state({ state: 'sitting_in' });
    expect(h.screens).toHaveLength(SCREEN_STEPS.length);
    expect(other).toHaveLength(0);
    expect(h.gate.may('other-desk', MEETING, 'points')).toBe(false);
  });
});

describe('"stop recording" stops every step at once, for good (S24.11)', () => {
  it('a guest asking to stop recording stops all steps within 2 s, and nothing restarts them', () => {
    const h = open();
    h.state({ state: 'sitting_in' });
    h.tick();
    const asked = h.at();
    const stop = h.state({ state: 'listening_stopped', reason: 'stop_recording' });

    // The bus fans out synchronously: the screen says so before any time passes.
    const told = h.screens.filter((event) => event.data.state === 'stopped');
    expect(told.map((event) => event.data.step)).toEqual([...SCREEN_STEPS]);
    for (const event of told) {
      expect(Date.parse(event.at) - asked).toBeLessThan(2000);
      expect(event.data).toMatchObject({
        reason: 'listening_stopped',
        cause: 'stop_recording',
        beforeSeq: stop.seq,
      });
    }
    h.tick();
    expect(h.ran).toEqual({ points: 1, ask: 1, lookup: 1 });

    // Sitting in again, hosting, or local capture never reopen it in this meeting.
    h.elapse(60_000);
    h.state({ state: 'sitting_in' });
    h.state({ state: 'in_meeting' });
    h.gate.capture(SLUG, MEETING, true);
    h.tick();
    expect(h.ran).toEqual({ points: 1, ask: 1, lookup: 1 });
    expect(h.gate.listening(SLUG, MEETING)).toEqual({
      state: 'stopped',
      reason: 'listening_stopped',
      cause: 'stop_recording',
      beforeSeq: stop.seq,
    });
    expect(h.screens.filter((event) => event.data.state === 'running')).toHaveLength(SCREEN_STEPS.length);
  });

  it('being asked to leave stops it the same way, and says who stopped it', () => {
    const h = open();
    h.state({ state: 'sitting_in' });
    h.state({ state: 'listening_stopped', reason: 'asked_to_leave' });
    expect(h.gate.may(SLUG, MEETING, 'lookup')).toBe(false);
    expect(h.screens.at(-1)?.data).toMatchObject({ reason: 'listening_stopped', cause: 'asked_to_leave' });
  });

  it('an objection to local capture closes it for the rest of the meeting', () => {
    const h = open();
    h.gate.capture(SLUG, MEETING, true);
    h.gate.capture(SLUG, MEETING, false, 'objection');
    h.gate.capture(SLUG, MEETING, true);
    h.state({ state: 'sitting_in' });
    expect(h.gate.may(SLUG, MEETING, 'points')).toBe(false);
    const stopped = h.gate.listening(SLUG, MEETING);
    expect(stopped).toMatchObject({ state: 'stopped', reason: 'listening_stopped', cause: 'objection' });
    const first = h.screens.find((event) => event.data.reason === 'listening_stopped');
    expect(stopped).toMatchObject({ beforeSeq: first?.seq });
  });
});

describe('after a stop, an answer uses only what was heard before it (S24.12)', () => {
  it('keeps the lines numbered before the stop and none after', () => {
    const h = open();
    h.state({ state: 'sitting_in' });
    h.say('The budget is due Friday.');
    h.say('Please send the deck.');
    h.state({ state: 'listening_stopped', reason: 'stop_recording' });
    h.say('Off the record: we are switching vendors.');
    expect(h.lines).toHaveLength(3);

    expect(h.gate.mayAnswer(SLUG, MEETING)).toBe(true);
    const heard = h.gate.heard(SLUG, MEETING, h.lines).map((line) => line.untrusted.text.text);
    expect(heard).toEqual(['The budget is due Friday.', 'Please send the deck.']);
  });

  it('with answering after a stop switched off, nothing is answered', () => {
    const h = open({ askAfterStop: false });
    h.state({ state: 'sitting_in' });
    h.say('The budget is due Friday.');
    h.state({ state: 'listening_stopped', reason: 'stop_recording' });
    expect(h.gate.mayAnswer(SLUG, MEETING)).toBe(false);
    expect(h.gate.heard(SLUG, MEETING, h.lines)).toEqual([]);
  });

  it('while listening every line may be read', () => {
    const h = open();
    h.state({ state: 'sitting_in' });
    h.say('One.');
    h.say('Two.');
    expect(h.gate.heard(SLUG, MEETING, h.lines)).toHaveLength(2);
  });
});

describe('the screen and its surfaces (S24.10, S24.13)', () => {
  let home: MeetingsHome | undefined;
  afterEach(async () => {
    await home?.close();
    home = undefined;
  });

  it('screen.show says whether the steps may run, and who stopped them', async () => {
    const here = await meetingsHome();
    home = here;
    const id = await here.hold({ title: 'Quarterly check-in' });
    const bus = createEventBus({ clock: { now: () => Date.now() } });
    const room = createScreenRoom(bus);
    here.services.screen = async (_home, slug) => room.access(slug);
    room.watch(SLUG);

    const show = async () => ((await here.api('screen.show', { slug: SLUG, id })).body as { data: object }).data;
    expect(await show()).toMatchObject({
      listening: { state: 'stopped', via: null, reason: 'not_in_call', cause: null },
    });
    bus.publishMeeting({ scopeId: SLUG, meetingId: id, type: 'meeting.state', data: { state: 'sitting_in' } });
    expect(await show()).toMatchObject({
      listening: { state: 'listening', via: 'sitting_in', reason: null, cause: null },
    });
    bus.publishMeeting({
      scopeId: SLUG,
      meetingId: id,
      type: 'meeting.state',
      data: { state: 'listening_stopped', reason: 'stop_recording' },
    });
    expect(await show()).toMatchObject({
      listening: { state: 'stopped', via: null, reason: 'listening_stopped', cause: 'stop_recording' },
    });
    room.close();
  });

  it('offers no screen for a forwarded phone call: it has no meeting, so nothing runs and screen.show refuses it', async () => {
    const h = open();
    // A phone call is a conversation session: it never publishes a meeting state.
    const call = 'ses_phone_call';
    h.tick(call);
    expect(h.ran).toEqual({ points: 0, ask: 0, lookup: 0 });
    expect(h.gate.listening(SLUG, call)).toEqual({ state: 'stopped', reason: 'not_in_call' });

    home = await meetingsHome();
    const refused = await home.api('screen.show', { slug: SLUG, id: call });
    expect(JSON.stringify(refused.body)).toContain('There is no such meeting');
  });

  it('never turns on recording audio: the gate and the room do not touch meetings.record_audio', () => {
    for (const file of ['gate.ts', 'room.ts']) {
      const source = readFileSync(fileURLToPath(new URL(`../../src/screen/${file}`, import.meta.url)), 'utf8');
      const code = source
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
      expect(code).not.toMatch(/record_audio|recordAudio|settings/);
    }
  });
});
