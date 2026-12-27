// Talk by voice (PANT-3415, D110): the Talk page's own voice conversation, in the same tab. The
// microphone goes to the operator listener as 16 kHz mono PCM over one same-origin WebSocket
// (`/api/v1/ui/voice`) and the assistant's audio comes back the same way, played as it arrives.
//
// The signed-in session's token goes in the socket's first message, never in its address: a browser
// cannot put a header on a WebSocket. The assistant is interrupted by speaking over it; the receptionist's
// voice worker hears that and stops, and this side keeps only a short lead of its audio queued so the
// stop is heard at once.

import type { TriedAssistant } from '../api/operations';
import type { PlayedSound } from '../live/face-motion';

export const VOICE_PATH = '/api/v1/ui/voice';
export const VOICE_RATE = 16000;
/** Microphone audio is sent in 20 ms frames. */
const FRAME_SAMPLES = 320;
/** The most assistant audio queued ahead of what is playing; beyond it, frames are dropped. */
const MAX_LEAD_S = 0.4;

/** What the server tells the page; `failed` is this side's own (no microphone, the socket broke). */
export type VoiceNotice =
  | { t: 'session'; id: string }
  | { t: 'ended'; reason?: 'timeout' }
  | { t: 'refused' }
  | { t: 'busy' }
  | { t: 'unavailable' }
  | { t: 'failed'; why: 'microphone' | 'connection' };

export interface VoiceOptions {
  slug: string;
  token: string;
  /** Holds this setup interview instead of a test call (PANT-3461). */
  interview?: string;
  /** Answers as this assistant, which is not saved (PANT-3532). */
  trying?: TriedAssistant;
  onNotice(notice: VoiceNotice): void;
}

export interface VoiceHandle {
  /** Ends the conversation: tells the server, then lets go of the microphone and the speaker. */
  end(): void;
  /** The newest moment of the assistant's voice as it is heard now, for its face; undefined before there is any. */
  sound(): PlayedSound | undefined;
  /** Whether the assistant can be heard now; its last word was played when this turns false. */
  talking(): boolean;
  /** How loud the person speaks now, 0 to 1, for the sign that shows it hears them. */
  level(): number;
}

/** True where the browser lets a page use the microphone: https, or this computer's own address. */
export function microphoneAllowedHere(): boolean {
  return window.isSecureContext !== false && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/** The socket address on the page's own origin: `wss:` on https, `ws:` on http. Nothing else is added. */
export function voiceSocketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${VOICE_PATH}`;
}

/** Float samples at `from` Hz to 16-bit samples at `to` Hz, by linear interpolation. */
export function toPcm16(input: Float32Array, from: number, to: number = VOICE_RATE): Int16Array {
  const length = Math.floor((input.length * to) / from);
  const out = new Int16Array(length);
  const step = from / to;
  for (let i = 0; i < length; i++) {
    const at = i * step;
    const low = Math.floor(at);
    const high = Math.min(low + 1, input.length - 1);
    const sample = (input[low] ?? 0) + ((input[high] ?? 0) - (input[low] ?? 0)) * (at - low);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

export function startVoice({ slug, token, interview, trying, onNotice }: VoiceOptions): VoiceHandle {
  let done = false;
  let socket: WebSocket | undefined;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let nextAt = 0;
  let heard: AnalyserNode | undefined;
  let samples: Float32Array<ArrayBuffer> | undefined;
  let mine: AnalyserNode | undefined;
  let loud: Float32Array<ArrayBuffer> | undefined;
  const playing = new Set<AudioBufferSourceNode>();

  const release = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    for (const source of playing) source.stop();
    playing.clear();
    void context?.close().catch(() => {});
  };
  const finish = (notice?: VoiceNotice) => {
    if (done) return;
    done = true;
    release();
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000);
    if (notice) onNotice(notice);
  };

  const play = (data: ArrayBuffer) => {
    if (!context || data.byteLength < 2) return;
    const pcm = new Int16Array(data, 0, Math.floor(data.byteLength / 2));
    const now = context.currentTime;
    if (nextAt < now) nextAt = now + 0.05;
    // A late or bursty link drops audio rather than letting the assistant fall behind what was said.
    if (nextAt - now > MAX_LEAD_S) return;
    const buffer = context.createBuffer(1, pcm.length, VOICE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = (pcm[i] ?? 0) / 0x8000;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(heard ?? context.destination);
    source.onended = () => playing.delete(source);
    playing.add(source);
    source.start(nextAt);
    nextAt += buffer.duration;
  };

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      return finish({ t: 'failed', why: 'microphone' });
    }
    if (done) return release();
    // Asked for at 16 kHz; a browser that runs its own rate is resampled below.
    try {
      context = new AudioContext({ sampleRate: VOICE_RATE });
    } catch {
      context = new AudioContext();
    }
    void context.resume().catch(() => {});
    const rate = context.sampleRate;
    // Everything the assistant says passes here on its way to the speaker, so its face moves with what is heard.
    heard = context.createAnalyser();
    heard.fftSize = rate > 24000 ? 2048 : 1024;
    heard.connect(context.destination);
    const input = context.createMediaStreamSource(stream);
    // How loud the person is, for the sign that shows it hears them. Nothing of it is kept.
    mine = context.createAnalyser();
    mine.fftSize = 512;
    input.connect(mine);
    const processor = context.createScriptProcessor(1024, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;
    input.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);

    socket = new WebSocket(voiceSocketUrl(window.location));
    socket.binaryType = 'arraybuffer';
    let live = false;
    let held = new Int16Array(0);
    processor.onaudioprocess = (event) => {
      if (!live || !socket || socket.readyState !== WebSocket.OPEN) return;
      const pcm = toPcm16(event.inputBuffer.getChannelData(0), rate);
      const joined = new Int16Array(held.length + pcm.length);
      joined.set(held);
      joined.set(pcm, held.length);
      let at = 0;
      for (; at + FRAME_SAMPLES <= joined.length; at += FRAME_SAMPLES) {
        socket.send(joined.slice(at, at + FRAME_SAMPLES).buffer);
      }
      held = joined.slice(at);
    };
    socket.onopen = () =>
      socket?.send(
        JSON.stringify({
          t: 'start',
          token,
          receptionist: slug,
          ...(interview ? { interview } : {}),
          ...(trying ? { trying } : {}),
        }),
      );
    socket.onmessage = (event: MessageEvent) => {
      if (done) return;
      if (event.data instanceof ArrayBuffer) return play(event.data);
      let notice: VoiceNotice | undefined;
      try {
        notice = JSON.parse(String(event.data)) as VoiceNotice;
      } catch {
        return;
      }
      if (notice.t === 'session' && typeof notice.id === 'string') {
        live = true;
        onNotice({ t: 'session', id: notice.id });
      } else if (notice.t === 'ended' || notice.t === 'refused' || notice.t === 'busy' || notice.t === 'unavailable') {
        finish(notice.t === 'ended' ? notice : { t: notice.t });
      }
    };
    socket.onclose = () => finish({ t: 'failed', why: 'connection' });
  })();

  return {
    end() {
      if (done) return;
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'end' }));
      finish({ t: 'ended' });
    },
    talking: () => !done && playing.size > 0,
    level() {
      if (done || !mine) return 0;
      loud ??= new Float32Array(mine.fftSize);
      mine.getFloatTimeDomainData(loud);
      let sum = 0;
      for (const sample of loud) sum += sample * sample;
      return Math.min(1, Math.sqrt(sum / loud.length) * 8);
    },
    sound() {
      if (done || !heard || !context) return undefined;
      samples ??= new Float32Array(heard.fftSize);
      heard.getFloatTimeDomainData(samples);
      return { samples, rate: context.sampleRate };
    },
  };
}
