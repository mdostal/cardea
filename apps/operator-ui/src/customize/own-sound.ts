// A sound of the operator's own (PANT-4293), from a file or the microphone. The browser reads whatever kind of
// sound file it can play and makes it into the one form the server takes: mono, 16 kHz, 16-bit WAV, at most two
// minutes. Nothing leaves the page before the person keeps it.

export const OWN_SOUND = { minSeconds: 10, maxSeconds: 120, rate: 16_000, maxFileBytes: 60 * 1024 * 1024 } as const;

export interface OwnSound {
  seconds: number;
  /** True when it was longer than two minutes and the rest was left out. */
  cut: boolean;
  /** The WAV file as base64. */
  audio: string;
}

/** A refusal in words for the person. */
export class OwnSoundError extends Error {}

/** Samples in -1..1 as a mono 16-bit WAV file. */
export function wavOf(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const words = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  words(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  words(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  words(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  });
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Reads a sound file or a recording. Fails with words for the person when it cannot be a room sound. */
export async function readOwnSound(file: Blob): Promise<OwnSound> {
  const { minSeconds, maxSeconds, rate, maxFileBytes } = OWN_SOUND;
  if (file.size > maxFileBytes) throw new OwnSoundError('That file is larger than 60 MB. Two minutes are enough.');
  let heard: AudioBuffer;
  try {
    heard = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new OwnSoundError('This browser cannot read that file as sound. Try an MP3, M4A or WAV file.');
  }
  if (heard.duration < minSeconds) {
    throw new OwnSoundError(`That is only ${Math.floor(heard.duration)} seconds. It needs at least ${minSeconds}.`);
  }
  const seconds = Math.min(heard.duration, maxSeconds);
  const context = new OfflineAudioContext(1, Math.floor(seconds * rate), rate);
  const source = context.createBufferSource();
  source.buffer = heard;
  source.connect(context.destination);
  source.start();
  const mono = (await context.startRendering()).getChannelData(0);
  return { seconds, cut: heard.duration > maxSeconds, audio: base64(wavOf(mono, rate)) };
}

export interface RoomRecording {
  /** Ends the recording; gives what was recorded. */
  stop(): Promise<Blob>;
  /** Ends it and drops what was recorded. */
  drop(): void;
}

export const canRecord = (): boolean =>
  window.isSecureContext !== false &&
  typeof MediaRecorder === 'function' &&
  typeof navigator.mediaDevices?.getUserMedia === 'function';

/** Records the room as it is: what makes a voice clear on a call would take the room away, so it is off. */
export async function recordRoom(): Promise<RoomRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const close = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  const parts: Blob[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch (error) {
    close();
    throw error;
  }
  recorder.ondataavailable = (event) => parts.push(event.data);
  const done = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      close();
      resolve(new Blob(parts, { type: recorder.mimeType }));
    };
  });
  try {
    recorder.start();
  } catch (error) {
    close();
    throw error;
  }
  const end = () => {
    if (recorder.state !== 'inactive') recorder.stop();
    // The microphone is let go whatever the recorder does.
    close();
  };
  return {
    stop() {
      end();
      return done;
    },
    drop: end,
  };
}
