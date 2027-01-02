import { afterEach, expect, it, vi } from 'vitest';
import { meetingEars } from '../../src/adapters/channel/meet-browser/ears.js';
import { installReceivers, toggleCapture } from '../../src/adapters/channel/meet-browser/remote-audio.js';
import { meetingClock } from '../meetings/rig.js';

afterEach(() => vi.unstubAllGlobals());

it('S10.05 isolates simultaneous peer tracks, starts after disclosure and drops ended receivers', () => {
  const deliver = vi.fn();
  const ears = meetingEars(meetingClock(), deliver, vi.fn(), vi.fn(), vi.fn());
  const streams: { push: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; final: (text: string) => void }[] =
    [];
  ears.start((final) => {
    const stream = { push: vi.fn(), close: vi.fn(), final };
    streams.push(stream);
    return stream;
  });
  const processors: { onaudioprocess?: (e: unknown) => void }[] = [];
  class Peer {
    track!: (event: unknown) => void;
    addEventListener(_key: string, fn: (event: unknown) => void) {
      this.track = fn;
    }
  }
  const top = { RTCPeerConnection: Peer, cardeaFrame: async (p: unknown) => ears.frame(p) };
  vi.stubGlobal('window', Object.assign(top, { top }));
  vi.stubGlobal('location', { origin: 'https://meet.google.com' });
  vi.stubGlobal('document', {
    querySelectorAll: () =>
      ['a', 'b'].map((id) => ({
        getAttribute: (key: string) => (key === 'data-track-id' ? id : null),
        closest: () => ({ getAttribute: () => `Guest ${id}` }),
      })),
  });
  vi.stubGlobal('MediaStream', class {});
  class Sink {
    muted = false;
    srcObject: unknown = null;
    play = vi.fn(async () => {});
    pause = vi.fn();
    constructor() {
      sinks.push(this);
    }
  }
  const sinks: Sink[] = [];
  vi.stubGlobal('Audio', Sink);
  vi.stubGlobal(
    'AudioContext',
    class {
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createScriptProcessor() {
        const node = { ...this.createMediaStreamSource(), onaudioprocess: undefined };
        processors.push(node);
        return node;
      }
    },
  );
  installReceivers();
  const peer = new top.RTCPeerConnection();
  const ended: (() => void)[] = [];
  for (const id of ['a', 'b'])
    peer.track({
      track: { kind: 'audio', id, addEventListener: (_: string, fn: () => void) => ended.push(fn) },
      streams: [],
    });
  const send = () =>
    processors.forEach((p, i) => {
      p.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512).fill(i ? -0.25 : 0.5) } });
    });
  send();
  expect(streams).toHaveLength(0);
  expect(sinks).toHaveLength(2);
  for (const sink of sinks) expect(sink.play).not.toHaveBeenCalled();
  toggleCapture(true);
  for (const sink of sinks) {
    expect(sink.muted).toBe(true);
    expect(sink.srcObject).not.toBeNull();
    expect(sink.play).toHaveBeenCalledOnce();
  }
  send();
  expect(streams.map((s) => s.push.mock.calls[0]?.[0][0])).toEqual([16384, -8192]);
  for (const stream of streams) expect(stream.push.mock.calls[0]?.[0].buffer.byteLength).toBe(1024);
  streams[1]?.final('Second');
  streams[0]?.final('First');
  expect(deliver.mock.calls.map(([line]) => [line.speaker, line.text])).toEqual([
    ['Guest b', 'Second'],
    ['Guest a', 'First'],
  ]);
  ended[0]?.();
  expect(sinks[0]?.srcObject).toBeNull();
  expect(sinks[1]?.srcObject).not.toBeNull();
  streams[0]?.final('late');
  ears.close();
  toggleCapture(false);
  for (const sink of sinks) {
    expect(sink.pause).toHaveBeenCalledOnce();
    expect(sink.srcObject).toBeNull();
  }
  expect(deliver).toHaveBeenCalledTimes(2);
  for (const stream of streams) expect(stream.close).toHaveBeenCalledOnce();
});

it('opens only for voice, feeds endpoint silence and retires idle streams even on a muted track', () => {
  const clock = meetingClock();
  const heard = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(clock, heard, vi.fn(), report, vi.fn());
  const open = vi.fn((_final: (s: string) => void, _failed: () => void) => ({ push: vi.fn(), close: vi.fn() }));
  ears.start(open);
  const send = (id: number, value: number) =>
    ears.frame({ id, at: clock.now(), audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64') });
  for (let id = 1; id <= 20; id++) send(id, 100);
  expect(open).not.toHaveBeenCalled();
  send(1, 1500);
  const first = open.mock.results[0]?.value;
  send(1, 0);
  expect(first.push).toHaveBeenCalledTimes(2);
  clock.elapse(5100);
  send(2, 0);
  ears.captions([]);
  expect(first.close).toHaveBeenCalledOnce();
  send(1, 0);
  expect(open).toHaveBeenCalledOnce();
  send(1, 1500);
  expect(open).toHaveBeenCalledTimes(2);
  open.mock.calls[0]?.[0]('stale');
  open.mock.calls[0]?.[1]();
  expect(report).not.toHaveBeenCalled();
  expect(heard).not.toHaveBeenCalled();
  ears.close();
});

it('uses a matching queued caption for an unmapped voice without guessing the next speaker', () => {
  const heard = vi.fn();
  const ears = meetingEars(meetingClock(), heard, vi.fn(), vi.fn(), vi.fn());
  let finish!: (text: string) => void;
  ears.start((final) => {
    finish = final;
    return { push: vi.fn(), close: vi.fn() };
  });
  ears.frame({ id: 1, at: 100, audio: Buffer.from(new Int16Array(512).fill(1200).buffer).toString('base64') });
  ears.captions([{ speaker: 'Guest A', text: 'Please wait.' }]);
  finish('Please wait');
  finish('Something else');
  expect(heard.mock.calls.map(([line]) => line.speaker)).toEqual(['Guest A', 'Participant']);
  ears.close();
});

it('discards pending captions and late finals across a breakout room move', () => {
  const deliver = vi.fn();
  const disable = vi.fn();
  const ears = meetingEars(meetingClock(), deliver, vi.fn(), vi.fn(), disable);
  const open = vi.fn((final: (text: string) => void) => ({ push: vi.fn(), close: () => final('old room') }));
  const packet = { id: 1, at: 100, audio: Buffer.from(new Int16Array(512).fill(1500).buffer).toString('base64') };
  ears.start(open);
  ears.frame(packet);
  ears.captions([{ text: 'old room', speaker: 'Guest A' }]);
  ears.pause();
  expect(disable).toHaveBeenCalledOnce();
  ears.frame(packet);
  expect(open).toHaveBeenCalledOnce();
  ears.start(open);
  ears.frame(packet);
  open.mock.calls[0]?.[0]('late');
  open.mock.calls[1]?.[0]('new room');
  ears.failed();
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ text: 'new room', speaker: 'Participant' }));
});

function hearingProbe(addressed = false) {
  const clock = meetingClock();
  const report = vi.fn();
  const caption = vi.fn();
  const ears = meetingEars(clock, vi.fn(), vi.fn(), report, vi.fn());
  let transcript!: (s: string) => void;
  ears.start(
    (final) => {
      transcript = final;
      return { push: vi.fn(), close: vi.fn() };
    },
    addressed ? caption : undefined,
  );
  const audio = Buffer.from(new Int16Array(512).fill(1400).buffer).toString('base64');
  function speak(frames: number, speakers = 1) {
    for (let i = 0; i < frames; i++) {
      clock.elapse(512 / 24);
      for (let id = 1; id <= speakers; id++) ears.frame({ id, at: clock.now(), audio });
    }
  }
  return { ears, clock, speak, report, caption, final: () => transcript('Here') };
}

it('reports 20 seconds of audio without words only once until hearing returns', () => {
  const { ears, speak, report, final } = hearingProbe();
  speak(937);
  expect(report).not.toHaveBeenCalled();
  speak(150);
  expect(report.mock.calls).toEqual([[{ fallback: 'no_utterance' }]]);
  final();
  speak(937);
  expect(report).toHaveBeenCalledOnce();
  speak(1);
  expect(report).toHaveBeenCalledTimes(2);
  ears.close();
});

it('counts sound that goes on, quiet takes it off again, and two voices at once count once', () => {
  const { ears, clock, speak, report } = hearingProbe();
  // Five seconds of sound and four of quiet: a second is left of each turn.
  for (let turn = 0; turn < 10; turn++) {
    speak(234, 2);
    clock.elapse(4000);
    ears.frame({ id: 1, at: clock.now(), audio: Buffer.alloc(1024).toString('base64') });
  }
  expect(report).not.toHaveBeenCalled();
  // A second in every half minute never adds up, however long it goes on.
  clock.elapse(30_000);
  for (let turn = 0; turn < 60; turn++) {
    speak(47);
    clock.elapse(29_000);
  }
  expect(report).not.toHaveBeenCalled();
  speak(937);
  expect(report).not.toHaveBeenCalled();
  speak(2);
  expect(report.mock.calls).toEqual([[{ fallback: 'no_utterance' }]]);
  ears.close();
});

it('counts delivered captions as hearing during unaddressed talk in addressed mode', () => {
  const { ears, speak, report, caption } = hearingProbe(true);
  for (let turn = 0; turn < 5; turn++) {
    speak(235);
    ears.captions([{ speaker: 'Participant', text: 'Still discussing the agenda.' }]);
  }
  expect(caption).toHaveBeenCalledTimes(5);
  expect(report).not.toHaveBeenCalled();
  speak(500);
  ears.captions([]);
  speak(438);
  expect(report.mock.calls).toEqual([[{ fallback: 'no_utterance' }]]);
  ears.close();
});

it('takes a caption that wrote the words a little differently as the same turn, whichever came first', () => {
  const clock = meetingClock();
  const heard = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(clock, heard, vi.fn(), report, vi.fn());
  const finals: ((text: string) => void)[] = [];
  ears.start((final) => {
    finals.push(final);
    return { push: vi.fn(), close: vi.fn() };
  });
  const frame = (value: number) =>
    ears.frame({
      id: 1,
      at: clock.now(),
      audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64'),
    });
  const wait = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 200) {
      clock.elapse(200);
      frame(0);
      ears.captions([]);
    }
  };
  frame(1500);
  ears.captions([{ speaker: 'Guest A', text: 'Merlow, this is a test. What can you do?' }]);
  finals[0]?.('Hi Marlow, this is a test. What can you do?');
  wait(4000);
  finals[0]?.('Could you help with online ordering?');
  ears.captions([{ speaker: 'Guest A', text: 'Could you help' }]);
  ears.captions([{ speaker: 'Guest A', text: 'with on line ordering?' }]);
  wait(4000);
  expect(heard.mock.calls.map(([line]) => [line.speaker, line.text])).toEqual([
    ['Guest A', 'Hi Marlow, this is a test. What can you do?'],
    ['Participant', 'Could you help with online ordering?'],
  ]);
  expect(report).not.toHaveBeenCalled();
  // Other words are another turn: the captions carry on when the recognizer missed it.
  ears.captions([{ speaker: 'Guest A', text: 'My number is on the website.' }]);
  wait(4000);
  expect(report.mock.calls).toEqual([[{ fallback: 'stt_failed' }]]);
  expect(heard).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'My number is on the website.' }));
  ears.close();
});
