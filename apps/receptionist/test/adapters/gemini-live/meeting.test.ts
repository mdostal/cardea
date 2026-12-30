import { expect, it, vi } from 'vitest';
import { downsample, meetingDuplex } from '../../../src/adapters/voice-runtime/gemini-live/meeting.js';
import type { MeetingPcm, MeetingUtterance, StreamingStt } from '../../../src/contracts/meeting.js';
import { type ConversationEvent, createEventBus, withEvents } from '../../../src/events/index.js';
import { createMeetingBehaviour } from '../../../src/meetings/behaviour/behaviour.js';
import { startTextSession } from '../../../src/meetings/text-session.js';
import { meetingClock, settle } from '../../meetings/rig.js';
import { LIVE_CONTACT, liveRig } from '../../support/gemini-live-rig.js';
import { scriptedTextMedia } from '../../support/scripted-joiner.js';

const frame = new Int16Array(512).fill(1800);
it('carries 24 to 16 kHz phase across three packets', () => {
  const convert = downsample();
  expect([convert(frame).length, convert(frame).length, convert(frame).length]).toEqual([680, 684, 684]);
});
async function meeting(addressed = false, onlyListens: () => boolean = () => false) {
  const rig = await liveRig({ meeting: true, openingLine: 'This is the AI desk.' });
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
    names: { receptionistName: 'Desk', answersFor: 'Studio' },
    listen: addressed ? 'addressed' : 'conversation',
  });
  const host = withEvents(behaviour.wrap({ begin: async () => rig.conversation }), bus, {
    scopeId: 'fixture',
    channel: { id: 'channel.meet-browser', kind: 'live' },
    clock,
    opening: (line) => line,
  });
  const conversation = await host.begin({ channelSessionRef: 'fixture', contact: LIVE_CONTACT });
  const session = startTextSession({
    media,
    conversation,
    contact: LIVE_CONTACT,
    timers: meetingClock(),
    duplex: meetingDuplex(rig.runtime, rig.now),
    mayInterrupt: behaviour.mayInterrupt,
    onlyListens,
    heard,
  });
  await settle();
  expect(stream).toBeUndefined();
  expect(rig.fake.sessions).toHaveLength(0);
  media.release();
  await session.announced;
  await rig.advance(60);
  return { behaviour, events, rig, session, media, play, heard, stream, caption, barge };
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

it('told to only listen while it runs, the captions are written down and no sound goes to the model (PANT-4301)', async () => {
  let listens = false;
  const { behaviour, events, rig, stream, media, caption, session } = await meeting(false, () => listens);
  const track = stream(vi.fn(), vi.fn());
  track.push(frame, { name: 'A', voiced: true });
  await rig.advance(100);
  const sent = rig.fake.latest().audioFrames();
  expect(sent).toBeGreaterThan(0);
  listens = true;
  behaviour.choose({ stance: 'notes', answersToName: false });
  track.push(frame, { name: 'A', voiced: true });
  media.hear('The example plan is ready.', 'A');
  caption({ text: 'The example plan is ready.', speaker: 'A' });
  await settle();
  await rig.advance(100);
  expect(rig.fake.latest().audioFrames()).toBe(sent);
  expect(
    rig.fake
      .latest()
      .clientTurns()
      .filter(({ role }) => role === 'user'),
  ).toEqual([]);
  expect(events.filter(({ type }) => type === 'turn.heard')).toHaveLength(1);
  await session.end({ by: 'operator_ended' });
});
