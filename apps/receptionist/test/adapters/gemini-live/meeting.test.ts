import { type ConversationLimits, defaultLimits } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { downsample, meetingDuplex } from '../../../src/adapters/voice-runtime/gemini-live/meeting.js';
import { LOST_AGAIN_MS } from '../../../src/adapters/voice-runtime/gemini-live/session.js';
import type { LiveConversation } from '../../../src/contracts/channel.js';
import { NEVER_SILENT_LINES } from '../../../src/contracts/index.js';
import type { MeetingPcm, MeetingUtterance, StreamingStt } from '../../../src/contracts/meeting.js';
import { type ConversationEvent, createEventBus, withEvents } from '../../../src/events/index.js';
import { createMeetingBehaviour } from '../../../src/meetings/behaviour/behaviour.js';
import { startTextSession } from '../../../src/meetings/text-session.js';
import { createVoiceGate } from '../../../src/meetings/voice-gate.js';
import { meetingClock, settle } from '../../meetings/rig.js';
import { LIVE_CONTACT, liveRig } from '../../support/gemini-live-rig.js';
import { scriptedTextMedia } from '../../support/scripted-joiner.js';

const frame = new Int16Array(512).fill(1800);
it('carries 24 to 16 kHz phase across three packets', () => {
  const convert = downsample();
  expect([convert(frame).length, convert(frame).length, convert(frame).length]).toEqual([680, 684, 684]);
});
async function meeting(
  addressed = false,
  limits?: ConversationLimits,
  more: { receptionistName?: string; operatorExpected?: () => boolean } = {},
) {
  const rig = await liveRig({ ...(limits ? { limits } : {}), meeting: true, openingLine: 'This is the AI desk.' });
  const media = scriptedTextMedia();
  media.holdSpeech = true;
  let stream!: StreamingStt;
  let caption!: (line: MeetingUtterance) => void;
  let barge!: () => void;
  const play = vi.fn(async (_b: Buffer) => {});
  const pcm: MeetingPcm = {
    listen(input, line, stop) {
      stream = input;
      caption = line;
      barge = stop;
    },
    play,
    stop: vi.fn(),
    synthesize: vi.fn(),
  };
  media.pcm = () => pcm;
  const heard = vi.fn();
  const clock = { now: rig.now };
  const events: ConversationEvent[] = [];
  const bus = createEventBus({ clock });
  bus.subscribe({ scopeId: 'fixture' }, (e) => {
    events.push(e);
  });
  const behaviour = createMeetingBehaviour({
    clock,
    names: { receptionistName: more.receptionistName ?? 'Desk', answersFor: 'Studio' },
    ...(more.operatorExpected === undefined ? {} : { operatorExpected: more.operatorExpected }),
    listen: addressed ? 'addressed' : 'conversation',
    operator: { roster() {}, who: (label) => (label === 'A' ? 'confirmed' : 'other') },
  });
  // As calls/host.ts gives a line to a speech model that is not linked: the next link begins with it.
  const held: LiveConversation = {
    ...rig.conversation,
    noteExchange(line) {
      if ('party' in line)
        console.error(
          'NOTE',
          JSON.stringify(line),
          rig.governor.observe({ type: 'heard', turn: line.party }),
          rig.governor.outcome(),
        );
      return undefined;
    },
  };
  const host = withEvents(behaviour.wrap({ begin: async () => held }), bus, {
    scopeId: 'fixture',
    channel: { id: 'channel.meet-browser', kind: 'live' },
    clock,
    opening: (line) => line,
  });
  const conversation = await host.begin({ channelSessionRef: 'fixture', contact: LIVE_CONTACT });
  // As the runner does it: every line and every sound passes the gate.
  const gate = createVoiceGate(behaviour.listens);
  behaviour.onListens(gate.changed);
  const gated = gate.around(media);
  if (gated.kind !== 'text') throw new Error('unreachable');
  const timers = meetingClock();
  const session = startTextSession({
    media: gated,
    conversation,
    contact: LIVE_CONTACT,
    timers,
    duplex: meetingDuplex(rig.runtime, rig.now),
    mayInterrupt: behaviour.mayInterrupt,
    hearCommand: behaviour.hearCommand,
    speaksAgain: behaviour.speaksAgain,
    wordsFirst: behaviour.wordsFirst,
    onRelink: behaviour.catchUp,
    onlyListens: behaviour.listens,
    onListens: behaviour.onListens,
    answerRight: behaviour.answerRight,
    heard,
  });
  await settle();
  expect(stream).toBeUndefined();
  expect(rig.fake.sessions).toHaveLength(0);
  media.release();
  await session.announced;
  await rig.advance(60);
  return { timers, behaviour, events, rig, session, media, play, heard, stream, caption, barge };
}
it('selects one labelled receiver, checks audio, rotates on goAway and answers again without repeating disclosure', async () => {
  const { events, rig, session, stream, media, play, heard, barge } = await meeting();
  const a = stream(vi.fn(), vi.fn()),
    b = stream(vi.fn(), vi.fn());
  a.push(frame, { name: 'A', voiced: true });
  b.push(new Int16Array(512).fill(-1800), { name: 'B', voiced: true });
  await rig.advance(200);
  b.push(new Int16Array(512).fill(-1800), { name: 'B', voiced: true });
  await rig.advance(40);
  const first = rig.fake.latest();
  expect(first.audioFrames()).toBe(2);
  const audio = first.received.flatMap((f) =>
    f.realtimeInput ? [(f.realtimeInput as { audio: { data: string; mimeType: string } }).audio] : [],
  );
  expect(audio.map((a) => Buffer.from(a.data, 'base64').readInt16LE())).toEqual([1800, -1800]);
  expect(audio[0]?.mimeType).toContain('16000');
  first.hear('Can you take a message?');
  void first.reply('Yes, what is your message?', { transcript: 'behind', lagMs: 500 });
  await rig.advance(350);
  expect(play).not.toHaveBeenCalled();
  first.goAway();
  await rig.advance(3500);
  expect(play).toHaveBeenCalled();
  expect(rig.fake.sessions).toHaveLength(2);
  const second = rig.fake.latest();
  expect(second.clientTurns()).toContainEqual({ role: 'user', text: 'Can you take a message?' });
  expect(media.spoken).toEqual(['This is the AI desk.']);
  play.mockClear();
  second.hear('What details do you need?');
  void second.reply('Your name and a time to call.');
  await rig.advance(2400);
  expect(heard).toHaveBeenCalledTimes(2);
  expect(
    rig.governor
      .state()
      .history.filter((line) => line.role === 'party')
      .map((line) => line.text),
  ).toEqual(['Can you take a message?', 'What details do you need?']);
  const lines = events.filter((e) => e.type === 'turn.heard' || e.type === 'reply.spoken');
  expect(lines.map((e) => e.type)).toEqual([
    'reply.spoken',
    'turn.heard',
    'reply.spoken',
    'turn.heard',
    'reply.spoken',
  ]);
  for (const line of lines) expect(line.untrusted?.text).toBeDefined();
  expect(play).toHaveBeenCalled();
  second.interrupt();
  await rig.advance(20);
  expect(media.interrupts).toBe(1);
  barge();
  expect(media.interrupts).toBe(2);
  await session.end({ by: 'caller_hung_up' });
  expect(second.closed).toBe(true);
});
it('keeps unrelated audio and captions local in addressed meetings', async () => {
  const { rig, session, stream, caption } = await meeting(true);
  stream(vi.fn(), vi.fn()).push(frame, { voiced: true });
  caption({ text: 'Private aside' });
  await rig.advance(40);
  const live = rig.fake.latest();
  expect(live.audioFrames()).toBe(0);
  expect(JSON.stringify(live.received)).not.toContain('Private aside');
  caption({ text: 'Desk, are you there?' });
  await rig.advance(40);
  expect(live.received).toContainEqual({ realtimeInput: { text: 'Desk, are you there?' } });
  await session.end({ by: 'caller_hung_up' });
});

describe('told to only listen while it runs (PANT-4301)', () => {
  const QUIET = { stance: 'notes', answersToName: false } as const;

  it('the captions are written down, and the link to the model is closed without ending anything', async () => {
    const { behaviour, events, rig, stream, media, caption, session } = await meeting();
    const track = stream(vi.fn(), vi.fn());
    track.push(frame, { name: 'A', voiced: true });
    await rig.advance(100);
    const live = rig.fake.latest();
    const sent = live.audioFrames();
    expect(sent).toBeGreaterThan(0);
    behaviour.choose(QUIET);
    track.push(frame, { name: 'A', voiced: true });
    media.hear('The example plan is ready.', 'A');
    caption({ text: 'The example plan is ready.', speaker: 'A' });
    await settle();
    await rig.advance(100);
    expect(live.closed).toBe(true);
    expect(live.audioFrames()).toBe(sent);
    expect(live.clientTurns().filter(({ role }) => role === 'user')).toEqual([]);
    expect(events.filter(({ type }) => type === 'turn.heard')).toHaveLength(1);
    // An hour later nothing was opened again, and it still hears.
    await rig.advance(3_000);
    expect(rig.fake.sessions).toHaveLength(1);
    media.hear('We go on with the example plan.', 'A');
    await settle();
    expect(events.filter(({ type }) => type === 'turn.heard')).toHaveLength(2);
    expect(rig.conversation.signal.aborted).toBe(false);
    await session.end({ by: 'operator_ended' });
  });

  it('an answer that is playing stops, and not a piece of it is played after', async () => {
    const { behaviour, rig, media, play, session } = await meeting();
    const live = rig.fake.latest();
    live.hear('What does the example plan cost?');
    void live.reply('The example plan costs ninety dollars a month, and the longer one is a little more than that.');
    for (let i = 0; i < 100 && play.mock.calls.length < 5; i += 1) await rig.advance(100);
    expect(play.mock.calls.length).toBeGreaterThanOrEqual(5);
    const played = play.mock.calls.length;
    const interrupts = media.interrupts;
    behaviour.choose(QUIET);
    await rig.advance(3_000);
    expect(play.mock.calls.length).toBe(played);
    expect(media.interrupts).toBe(interrupts + 1);
    await session.end({ by: 'operator_ended' });
  });

  it('after a link that was lost before, it goes on listening, and answers the captions when it may speak again', async () => {
    const { behaviour, rig, media, session } = await meeting();
    rig.fake.latest().close(1011);
    await rig.advance(200);
    expect(rig.fake.sessions).toHaveLength(2);
    behaviour.choose(QUIET);
    await rig.advance(200);
    rig.fake.latest().close(1011);
    await rig.advance(200);
    media.hear('The example plan is ready.', 'A');
    await settle();
    expect(rig.handled).toEqual([]);
    behaviour.choose({ stance: 'host' });
    media.hear('Can you hear us again?', 'A');
    await settle();
    expect(rig.handled).toHaveLength(1);
    await session.end({ by: 'operator_ended' });
  });
});

describe('told in the room to be quiet (PANT-4524)', () => {
  it('the link is closed from that moment, "Okay." is a fixed line, and nothing is played after it', async () => {
    const { behaviour, rig, media, play, session } = await meeting();
    const live = rig.fake.latest();
    live.hear('What does the example plan cost?');
    void live.reply('The example plan costs ninety dollars a month, and the longer one is a little more than that.');
    for (let i = 0; i < 100 && play.mock.calls.length < 5; i += 1) await rig.advance(100);
    const played = play.mock.calls.length;
    expect(played).toBeGreaterThanOrEqual(5);
    media.holdSpeech = false;
    media.hear('Desk, be quiet for the rest of the call, please.', 'A');
    await settle();
    await rig.advance(3_000);
    expect(live.closed).toBe(true);
    expect(play.mock.calls.length).toBe(played);
    expect(media.spoken.at(-1)).toBe('Okay.');
    media.hear('Desk, what does the longer plan cost?', 'B');
    await settle();
    expect(media.spoken.at(-1)).toBe('Okay.');
    expect(rig.fake.sessions).toHaveLength(1);
    expect(behaviour.quieted()).toBe(true);
    await session.end({ by: 'operator_ended' });
  });

  it('heard by the model alone nobody is known to have said it; the caption with its speaker holds', async () => {
    const { behaviour, rig, media, session } = await meeting();
    const live = rig.fake.latest();
    live.hear('Desk, please stop talking.');
    void live.reply('Of course, I will be quiet from now on, and I will not say another word.');
    await rig.advance(1_000);
    expect(behaviour.quieted()).toBe(false);
    media.holdSpeech = false;
    media.hear('Desk, please stop talking.', 'A');
    await settle();
    expect(behaviour.quieted()).toBe(true);
    await rig.advance(1_000);
    expect(live.closed).toBe(true);
    await session.end({ by: 'operator_ended' });
  });

  it.each([
    ['after a pause', 'Desk, give us a minute, please.', undefined],
    ['when it is lifted', 'Desk, be quiet for the rest of the call.', 'Desk, you can speak again.'],
  ])('%s the link is there again, with what was said meanwhile', async (_when, hush, lift) => {
    // The pause alone is longer than a whole call with the usual limits.
    const limits = { ...defaultLimits, maxCostUnits: 1_000_000, maxDurationMs: 600_000, maxSilenceMs: 600_000 };
    const { timers, rig, media, play, session } = await meeting(false, limits);
    media.holdSpeech = false;
    media.hear(hush, 'A');
    await settle();
    await rig.advance(2_000);
    expect(rig.fake.latest().closed).toBe(true);
    media.hear('The gate will be painted green.', 'B');
    await settle();
    expect(rig.fake.sessions).toHaveLength(1);
    if (lift !== undefined) media.hear(lift, 'A');
    else await rig.advance(3 * 60_000);
    await settle();
    timers.elapse(2_000);
    await rig.advance(2_000);
    expect(rig.fake.sessions).toHaveLength(2);
    const live = rig.fake.latest();
    expect(JSON.stringify(live.clientTurns())).toContain('B: The gate will be painted green.');
    play.mockClear();
    live.hear('What does the example plan cost?');
    void live.reply('Ninety dollars a month.');
    await rig.advance(3_000);
    expect(play).toHaveBeenCalled();
    await session.end({ by: 'operator_ended' });
  });
});

describe('a runtime that answers by itself, against the table in docs/meetings.md (PANT-4527)', () => {
  const sound = async (room: Awaited<ReturnType<typeof meeting>>): Promise<number> => {
    const before = room.rig.fake.latest().audioFrames();
    const track = room.stream(vi.fn(), vi.fn());
    track.push(frame, { name: 'B', voiced: true });
    await room.rig.advance(100);
    return room.rig.fake.latest().audioFrames() - before;
  };
  /** The words it gets of a caption. */
  const words = async (room: Awaited<ReturnType<typeof meeting>>, text: string): Promise<boolean> => {
    room.caption({ text, speaker: 'B' });
    await room.rig.advance(40);
    return JSON.stringify(room.rig.fake.latest().received).includes(JSON.stringify(text).slice(1, -1));
  };

  it('alone with one guest it runs free: it hears the sound itself', async () => {
    const room = await meeting();
    room.behaviour.people(1);
    expect(await sound(room)).toBeGreaterThan(0);
    await room.session.end({ by: 'operator_ended' });
  });

  it('in a group it gets no sound, and words only when the rule says yes', async () => {
    const room = await meeting();
    room.behaviour.people(2);
    expect(await sound(room)).toBe(0);
    expect(await words(room, 'What do you think of the gate?')).toBe(false);
    expect(await words(room, 'Anna, can you close the door?')).toBe(false);
    expect(await words(room, 'Desk, what does the example plan cost?')).toBe(true);
    expect(await words(room, 'Wait, are you a real person?')).toBe(true);
    expect(await words(room, 'Please stop recording.')).toBe(true);
    expect(room.play).not.toHaveBeenCalled();
    await room.session.end({ by: 'operator_ended' });
  });

  it('its name, written the wrong way, counts', async () => {
    const room = await meeting(false, undefined, { receptionistName: 'Robin' });
    room.behaviour.people(2);
    expect(await words(room, 'Robert, what does it cost?')).toBe(false);
    expect(await words(room, 'Robyn, what does it cost?')).toBe(true);
    await room.session.end({ by: 'operator_ended' });
  });

  it('where the operator is expected it gets words first, also with one guest', async () => {
    const room = await meeting(false, undefined, { operatorExpected: () => true });
    room.behaviour.people(1);
    expect(await sound(room)).toBe(0);
    expect(await words(room, 'Anna, can you close the door?')).toBe(false);
    expect(await words(room, 'What does the example plan cost?')).toBe(true);
    await room.session.end({ by: 'operator_ended' });
  });

  it('only listening its link is closed', async () => {
    const room = await meeting();
    const live = room.rig.fake.latest();
    room.behaviour.choose({ stance: 'notes' });
    await room.rig.advance(100);
    expect(live.closed).toBe(true);
    await room.session.end({ by: 'operator_ended' });
  });
});

it('a second loss of the link long after the first is mended like the first (PANT-4301)', async () => {
  const { rig, session } = await meeting(false, {
    ...defaultLimits,
    maxCostUnits: 1_000_000,
    maxSilenceMs: 10 * LOST_AGAIN_MS,
    maxDurationMs: 10 * LOST_AGAIN_MS,
  });
  rig.fake.latest().close(1011);
  await rig.advance(200);
  rig.wait(LOST_AGAIN_MS);
  await rig.advance(200);
  rig.fake.latest().close(1011);
  await rig.advance(200);
  expect(rig.fake.sessions).toHaveLength(3);
  rig.fake.latest().close(1011);
  await rig.advance(200);
  expect(rig.fake.sessions).toHaveLength(3);
  await session.done;
});

for (const long of [false, true])
  it(`on an ordinary call, a second loss ${long ? 'ten minutes after the first is mended too' : 'soon after the first ends it'} (PANT-4301)`, async () => {
    const rig = await liveRig({
      limits: {
        ...defaultLimits,
        maxCostUnits: 1_000_000,
        maxSilenceMs: 10 * LOST_AGAIN_MS,
        maxDurationMs: 10 * LOST_AGAIN_MS,
      },
    });
    await rig.advance(200);
    rig.fake.latest().close(1011);
    await rig.advance(200);
    expect(rig.fake.sessions).toHaveLength(2);
    rig.wait(long ? LOST_AGAIN_MS : 1_000);
    await rig.advance(200);
    rig.fake.latest().close(1011);
    await rig.advance(200);
    expect(rig.fake.sessions).toHaveLength(long ? 3 : 2);
    expect(rig.ttsLines.filter((line) => line === NEVER_SILENT_LINES.failure)).toHaveLength(long ? 0 : 1);
  });
