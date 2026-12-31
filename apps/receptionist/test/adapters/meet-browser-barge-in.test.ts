import { expect, it, vi } from 'vitest';
import { mediaFor } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { startTextSession } from '../../src/meetings/text-session.js';
import { meetingClock, settle } from '../meetings/rig.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { scriptedTextMedia } from '../support/scripted-joiner.js';

it('S10.06 stops active playback before transcription, keeps the interrupting turn and measures reply onset', async () => {
  let send!: (packet: unknown) => void;
  let final!: (text: string) => void;
  let finish!: (time: number) => void;
  const clock = meetingClock(0);
  const left = new AbortController();
  const stop = vi.fn(async () => {
    finish(100);
    return clock.now();
  });
  const media = mediaFor(
    {
      admitted: () => true,
      pcm: vi.fn(),
      drained: vi.fn(),
      enter: vi.fn(),
      rooms: vi.fn(),
      ensureCaptions: vi.fn(),
      ensureCamera: vi.fn(),
      roomSound: vi.fn(),
      stopRoomSound: vi.fn(),
      sound: vi.fn(),
      joinLiveKit: vi.fn(),
      leaveLiveKit: vi.fn(),
      setCameraState: vi.fn(),
      setRoomAllowed: vi.fn(),
      leave: vi.fn(),
      others: vi.fn(async () => []),
      hosts: vi.fn(async () => false),
      removePerson: vi.fn(),
      endRoom: vi.fn(),
      clearRoom: vi.fn(async () => {}),
      read: vi.fn(),
      async capture(cb) {
        if (cb) send = cb;
        return true;
      },
      play: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      stop,
    },
    {
      id: 'fake',
      formats: ['wav'],
      maxChars: 4000,
      async speak() {
        return { audio: Buffer.of(1), format: 'wav' };
      },
    },
    clock,
    async () => left.abort(),
    left.signal,
    vi.fn(),
    (cb) => {
      final = cb;
      return { push: vi.fn(), close: vi.fn() };
    },
  );
  const report = vi.fn();
  const heard = vi.fn();
  media.onUtterance(heard);
  let allowed = false;
  const mayInterrupt = vi.fn(() => allowed);
  media.listen?.(mayInterrupt, report);
  const playing = media.speak('Reply', 50);
  await settle();
  const frame = (value: number) =>
    send({ id: 1, at: clock.now(), audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64') });
  clock.elapse(110);
  frame(1500);
  clock.elapse(22);
  frame(1500);
  expect(stop).not.toHaveBeenCalled();
  allowed = true;
  clock.elapse(170);
  frame(0);
  clock.elapse(22);
  frame(1500);
  expect(stop).not.toHaveBeenCalled();
  for (let i = 0; i < 5; i++) {
    expect(stop).not.toHaveBeenCalled();
    clock.elapse(22);
    frame(1500);
  }
  expect(stop).toHaveBeenCalledOnce();
  await playing;
  expect(report).toHaveBeenCalledWith({ bargeMs: 131 });
  expect(report).toHaveBeenCalledWith({ replyMs: 50 });
  final('Please wait');
  expect(heard).toHaveBeenCalledWith({ text: 'Please wait', speaker: 'Participant', speechEnd: 434 });
  mayInterrupt.mockClear();
  clock.elapse(170);
  frame(0);
  for (let i = 0; i < 7; i++) {
    clock.elapse(22);
    frame(1500);
  }
  expect(mayInterrupt).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  await media.close();
});

it('S10.06 removes an interrupted reply from history and processes the next final once', async () => {
  const clock = meetingClock();
  const media = scriptedTextMedia();
  let barge!: () => boolean;
  media.listen = (allowed) => {
    barge = allowed;
  };
  const conversation = createScriptedConversation(() => ({ say: 'Long reply' }), 'meeting-test');
  const session = startTextSession({
    media,
    conversation,
    timers: clock,
    contact: { contactId: 'meeting:test', assurance: 'claimed' },
  });
  await session.announced;
  media.holdSpeech = true;
  media.hear('First');
  await settle();
  expect(barge()).toBe(true);
  media.interrupt();
  media.holdSpeech = false;
  media.hear('Second');
  await settle();
  expect(conversation.interrupted).toEqual(['']);
  expect(conversation.turns).toHaveLength(2);
  await media.close();
  await session.done;
});
