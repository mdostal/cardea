// PANT-3415: the Talk page's voice module. The socket is on the page's own origin with nothing added
// to its address; the signed-in token goes only in the first message; microphone audio is sent as
// 16 kHz PCM after the session starts; End tells the server and lets go of the microphone.
import { afterEach, expect, it, vi } from 'vitest';
import { levelOf, startVoice, toPcm16, VOICE_PATH, type VoiceNotice, voiceSocketUrl } from '../src/talk/voice';

it('the socket address is the page origin and the voice path, wss on https', () => {
  expect(voiceSocketUrl({ protocol: 'https:', host: 'cardea.example:8443' })).toBe(
    `wss://cardea.example:8443${VOICE_PATH}`,
  );
  expect(voiceSocketUrl({ protocol: 'http:', host: '127.0.0.1:7781' })).toBe(`ws://127.0.0.1:7781${VOICE_PATH}`);
});

it('resamples float audio to 16 kHz PCM16 and clamps it', () => {
  const out = toPcm16(new Float32Array(480).fill(0.5), 48000);
  expect(out).toHaveLength(160);
  expect(out[0]).toBe(Math.floor(0.5 * 0x7fff));
  expect(Array.from(toPcm16(new Float32Array([2, -2]), 16000))).toEqual([0x7fff, -0x8000]);
});

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | undefined;
  readyState = 0;
  binaryType = 'blob';
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeSocket.last = undefined;
});

it('sends the token in the first message only, audio after the session, and End lets go', async () => {
  const stopped: string[] = [];
  const track = { stop: () => stopped.push('track') };
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) },
  });
  let process: ((event: unknown) => void) | undefined;
  const node = () => ({ connect: () => {}, gain: { value: 1 } });
  class FakeContext {
    sampleRate = 16000;
    currentTime = 0;
    destination = {};
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = node;
    createGain = node;
    createAnalyser = () => ({ connect: () => {}, fftSize: 2048, getFloatTimeDomainData: () => {} });
    createScriptProcessor() {
      const processor = {
        connect: () => {},
        set onaudioprocess(fn: (event: unknown) => void) {
          process = fn;
        },
      };
      return processor;
    }
  }
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('WebSocket', FakeSocket);

  const notices: VoiceNotice[] = [];
  const handle = startVoice({ slug: 'studio', token: 'secret-token', onNotice: (n) => notices.push(n) });
  await vi.waitFor(() => expect(FakeSocket.last).toBeTruthy());
  const socket = FakeSocket.last as FakeSocket;
  expect(socket.url).not.toContain('secret-token');
  expect(socket.url.endsWith(VOICE_PATH)).toBe(true);
  socket.readyState = 1;
  socket.onopen?.();
  expect(JSON.parse(socket.sent[0] as string)).toEqual({ t: 'start', token: 'secret-token', receptionist: 'studio' });

  const frame = { inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.1) } };
  process?.(frame);
  expect(socket.sent).toHaveLength(1);
  socket.onmessage?.({ data: JSON.stringify({ t: 'session', id: 'local-voice-1' }) });
  expect(notices).toEqual([{ t: 'session', id: 'local-voice-1' }]);
  process?.(frame);
  // 1024 samples make three whole 20 ms frames; the rest waits for the next block.
  const audio = socket.sent.slice(1) as ArrayBuffer[];
  expect(audio).toHaveLength(3);
  expect(audio.every((b) => b.byteLength === 640)).toBe(true);
  // Nothing of the assistant is playing yet, so the face's mouth is still.
  expect(handle.level()).toBe(0);

  handle.end();
  expect(JSON.parse(socket.sent.at(-1) as string)).toEqual({ t: 'end' });
  expect(stopped).toEqual(['track']);
  expect(notices.at(-1)).toEqual({ t: 'ended' });
  expect(socket.readyState).toBe(3);
});

it('a refused microphone says so and opens no socket', async () => {
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        throw new Error('denied');
      },
    },
  });
  vi.stubGlobal('WebSocket', FakeSocket);
  const notices: VoiceNotice[] = [];
  startVoice({ slug: 'studio', token: 't', onNotice: (n) => notices.push(n) });
  await vi.waitFor(() => expect(notices).toEqual([{ t: 'failed', why: 'microphone' }]));
  expect(FakeSocket.last).toBeUndefined();
});

// PANT-3421: the live face's mouth follows the loudness of the assistant's audio that is playing now.
it('measures the loudness of what is playing, 0 when silent, capped at 1', () => {
  const analyserOf = (value: number) => ({
    fftSize: 4,
    getFloatTimeDomainData: (into: Float32Array) => into.fill(value),
  });
  expect(levelOf(analyserOf(0), new Float32Array(4))).toBe(0);
  expect(levelOf(analyserOf(0.1), new Float32Array(4))).toBeCloseTo(0.4, 5);
  expect(levelOf(analyserOf(0.9), new Float32Array(4))).toBe(1);
});
