// D79 on a Plivo call: the bridge sends the room sound alone between lines, mixes it under each
// spoken line, never clips, and stops it when the stream closes (which is how a call is handed over).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaBridge, type Speech } from '../../../src/adapters/channel/phone-plivo/media.js';
import type { PublicSocket } from '../../../src/contracts/public-routes.js';
import { createRoomSoundMixer } from '../../../src/room-sound/mixer.js';
import { muLawDecode, muLawEncode, rmsDbfs } from '../../../src/room-sound/pcm.js';

const RATE = 8000;

function tone(seconds: number, hz: number, amplitude: number): Int16Array {
  const out = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * hz * i) / RATE));
  return out;
}

function fakeSocket() {
  const sent: Array<Record<string, unknown>> = [];
  const closers: Array<() => void> = [];
  let open = true;
  const socket: PublicSocket = {
    onMessage: () => undefined,
    onClose: (cb) => void closers.push(cb),
    send: (text) => void sent.push(JSON.parse(text)),
    close: () => {
      if (!open) return;
      open = false;
      for (const cb of closers) cb();
    },
    isOpen: () => open,
  };
  /** The audio played so far, decoded. */
  const audio = (): Int16Array[] =>
    sent
      .filter((m) => m.event === 'playAudio')
      .map((m) => muLawDecode(Buffer.from((m.media as { payload: string }).payload, 'base64')));
  return { socket, sent, audio };
}

function fakeSpeech(spoken: Int16Array): Speech {
  return {
    listen: () => ({ audio: () => undefined, close: () => undefined }),
    speak: async () => muLawEncode(spoken),
  };
}

const samples = (chunks: Int16Array[]) => chunks.reduce((n, c) => n + c.length, 0);
const join = (chunks: Int16Array[]): Int16Array => {
  const out = new Int16Array(samples(chunks));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
};

describe('D79 room sound on a Plivo call', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const mixer = (levelDbfs = -46) =>
    createRoomSoundMixer({ clip: tone(2, 220, 8000), sampleRate: RATE, levelDbfs, random: () => 0.25 });

  it('sends nothing but speech when there is no room sound', async () => {
    const { socket, audio } = fakeSocket();
    const bridge = mediaBridge(socket, 's1', 'c1', fakeSpeech(tone(0.5, 440, 12000)));
    bridge.relay.onMessage(() => undefined);
    await vi.advanceTimersByTimeAsync(1000);
    expect(audio()).toHaveLength(0);
    bridge.relay.send(JSON.stringify({ type: 'text', token: 'Hello.' }));
    await vi.advanceTimersByTimeAsync(10);
    expect(samples(audio())).toBe(4000);
  });

  it('plays the bed alone between lines, at its level and close to the clock', async () => {
    const { socket, audio } = fakeSocket();
    const bridge = mediaBridge(socket, 's1', 'c1', fakeSpeech(tone(0.5, 440, 12000)));
    bridge.roomSound(mixer());
    await vi.advanceTimersByTimeAsync(1000);
    const sent = join(audio());
    // One second of clock, never more than the lead ahead of it.
    expect(sent.length).toBeGreaterThanOrEqual(RATE);
    expect(sent.length).toBeLessThanOrEqual(RATE * 1.3);
    // Past the fade-in, the bed sits at its set level (mu-law costs a fraction of a dB).
    expect(rmsDbfs(sent.subarray(RATE / 2))).toBeGreaterThan(-47.5);
    expect(rmsDbfs(sent.subarray(RATE / 2))).toBeLessThan(-44.5);
  });

  it('mixes the bed under a spoken line without clipping or covering it', async () => {
    const { socket, audio, sent } = fakeSocket();
    const voice = tone(0.5, 440, 30000);
    const bridge = mediaBridge(socket, 's1', 'c1', fakeSpeech(voice));
    bridge.roomSound(mixer(-36));
    bridge.relay.onMessage(() => undefined);
    const before = audio().length;
    bridge.relay.send(JSON.stringify({ type: 'text', token: 'Hello.' }));
    await vi.advanceTimersByTimeAsync(10);
    const line = join(audio().slice(before));
    expect(line.length).toBe(voice.length);
    // The line is the voice with something under it, not the voice alone and not louder than full scale.
    const plain = muLawDecode(muLawEncode(voice));
    expect(Array.from(line)).not.toEqual(Array.from(plain));
    for (const s of line) expect(Math.abs(s)).toBeLessThanOrEqual(32767);
    expect(Math.abs(rmsDbfs(line) - rmsDbfs(plain))).toBeLessThan(1);
    // While the line plays, no bed-only audio is queued behind it.
    const during = audio().length;
    await vi.advanceTimersByTimeAsync(300);
    expect(audio().length).toBe(during);
    // The carrier says the line has played: the bed carries on alone.
    const checkpoint = sent.find((m) => m.event === 'checkpoint') as { name: string };
    bridge.frame(JSON.stringify({ streamId: 's1', event: 'playedStream', name: checkpoint.name }));
    await vi.advanceTimersByTimeAsync(300);
    expect(audio().length).toBeGreaterThan(during);
  });

  it('stops the bed when the stream closes, as on a handover to a person', async () => {
    const { socket, audio } = fakeSocket();
    const bed = mixer();
    const bridge = mediaBridge(socket, 's1', 'c1', fakeSpeech(tone(0.2, 440, 12000)));
    bridge.roomSound(bed);
    await vi.advanceTimersByTimeAsync(500);
    bridge.relay.close(1000);
    await vi.advanceTimersByTimeAsync(10);
    expect(bed.stopped).toBe(true);
    expect(socket.isOpen()).toBe(false);
    // The last piece fades to silence, and nothing follows it.
    const last = audio().at(-1) as Int16Array;
    expect(Math.abs(last[last.length - 1] ?? 1)).toBeLessThanOrEqual(8);
    const count = audio().length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(audio().length).toBe(count);
  });

  it('never starts a bed on a stream that has ended', async () => {
    const { socket, audio } = fakeSocket();
    const bridge = mediaBridge(socket, 's1', 'c1', fakeSpeech(tone(0.2, 440, 12000)));
    socket.close(1000);
    bridge.roomSound(mixer());
    await vi.advanceTimersByTimeAsync(1000);
    expect(audio()).toHaveLength(0);
  });
});
