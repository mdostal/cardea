// The sound of a meeting, written while it runs (PANT-4250, s42-sound): what several sources give is mixed into one
// track and appended to an MP3 of a constant rate, a second at a time.
//
// - Constant rate (48 kbit/s, 21.6 MB an hour): every frame is as long as every other, so a file that was cut off
//   plays to its last whole frame, a place in it is a place in time, and it can be gone on with after a restart.
// - A place in the file is a time since `beganAtMs`. Where a source gives nothing there is silence, so a line of the
//   transcript is always found at its own time.
// - Nothing here reaches the conversation: a write that fails ends the sound, never the meeting.
import {
  closeSync,
  existsSync,
  fdatasyncSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { createMp3Encoder } from 'wasm-media-encoders';

/** The rate of every source: what the meeting page and the local capture give. */
export const SOUND_RATE = 24_000;
const KBPS = 48;
const FRAME_SAMPLES = 576;
const FRAME_BYTES = (KBPS * 1000 * FRAME_SAMPLES) / (8 * SOUND_RATE);
export const SOUND_BYTES_PER_HOUR = (KBPS * 1000 * 3600) / 8;

const perMs = SOUND_RATE / 1000;
const WRITE_MS = 1_000;
/** How long what was heard waits for the other sources before it is written. */
const DELAY = 1 * SOUND_RATE;
/** How long a source that is late is waited for. With `DELAY` and `WRITE_MS` this is what a kill can lose. */
const LATE = 5 * SOUND_RATE;
/** A source this far off its own time had a gap; less is jitter. */
const JITTER = 1 * SOUND_RATE;
/** The most kept in memory. */
const WINDOW = 12 * SOUND_RATE;
/** How much silence is written at once after a gap: about 50 ms of work. */
const PIECE = 10 * SOUND_RATE;
/** How often the file is forced to the disk, for a power cut. */
const SYNC_MS = 5_000;

export interface SoundClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SoundTrack {
  /** Adds what `source` heard; `atMs` is when its last sample was heard. */
  push(source: string, samples: Int16Array, atMs: number): void;
  /** Since when nothing is recorded any more; undefined while it is. */
  lostAtMs(): number | undefined;
  /** Writes what is there and closes the file. A second stop does nothing. */
  stop(): void;
}

export interface SoundTrackOptions {
  path: string;
  /** The time the file begins at, also when it is gone on with. */
  beganAtMs: number;
  clock: SoundClock;
  /** A source that never pauses and gives nothing for this long is gone. Left out where silence gives nothing. */
  silentMs?: number;
  warn?(error: unknown, message: string): void;
}

export async function openSoundTrack(options: SoundTrackOptions): Promise<SoundTrack> {
  const { path, beganAtMs, clock } = options;
  const encoder = await createMp3Encoder();
  encoder.configure({ sampleRate: SOUND_RATE, channels: 1, bitrate: KBPS });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const file = openSync(path, existsSync(path) ? 'r+' : 'wx', 0o600);
  // A frame that was cut off is taken away, so the next one is found.
  const frames = Math.floor(fstatSync(file).size / FRAME_BYTES);
  ftruncateSync(file, frames * FRAME_BYTES);
  let bytes = frames * FRAME_BYTES;

  const mixed = new Float32Array(WINDOW);
  /** Everything before this sample is in the file. */
  let written = frames * FRAME_SAMPLES;
  /** The sample each source goes on at. */
  const next = new Map<string, number>();
  let lastHeardMs = clock.now();
  let syncedAtMs = clock.now();
  let failedAtMs: number | undefined;
  let stopped = false;
  let timer: unknown;

  const sampleAt = (ms: number) => Math.round((ms - beganAtMs) * perMs);

  const append = (data: Uint8Array) => {
    for (let at = 0; at < data.length; ) at += writeSync(file, data, at, data.length - at, bytes + at);
    bytes += data.length;
  };

  const writeTo = (end: number) => {
    while (written < end) {
      const from = written % WINDOW;
      const count = Math.min(end - written, WINDOW - from, SOUND_RATE);
      const part = mixed.slice(from, from + count);
      for (let i = 0; i < count; i += 1) part[i] = Math.max(-1, Math.min(1, part[i] as number));
      mixed.fill(0, from, from + count);
      // The encoder gives a view of its own memory, which is good until the next call.
      append(encoder.encode([part]));
      written += count;
    }
  };

  // Going on after a long gap: its silence is written in pieces, so a running call is never held up by it.
  try {
    while (sampleAt(clock.now()) - DELAY - written > PIECE) {
      writeTo(written + PIECE);
      await new Promise((resolve) => setImmediate(resolve));
    }
  } catch (error) {
    closeSync(file);
    throw error;
  }
  lastHeardMs = clock.now();

  const failed = (error: unknown) => {
    if (failedAtMs !== undefined) return;
    failedAtMs = clock.now();
    options.warn?.(error, 'the sound of a meeting could not be written any further; the notes go on');
  };

  const tick = () => {
    timer = undefined;
    if (stopped || failedAtMs !== undefined) return;
    try {
      const now = clock.now();
      let end = sampleAt(now) - DELAY;
      for (const at of next.values()) if (at > end - LATE) end = Math.min(end, at);
      writeTo(end);
      if (now - syncedAtMs >= SYNC_MS) {
        fdatasyncSync(file);
        syncedAtMs = now;
      }
      timer = clock.setTimeout(tick, WRITE_MS);
    } catch (error) {
      failed(error);
    }
  };
  timer = clock.setTimeout(tick, WRITE_MS);

  const lostAtMs = () => {
    if (failedAtMs !== undefined) return failedAtMs;
    return options.silentMs !== undefined && clock.now() - lastHeardMs >= options.silentMs ? lastHeardMs : undefined;
  };
  /** Read once more at the stop, and not after it: time goes on then. */
  let lostAtStop: number | undefined;

  return {
    push(source, samples, atMs) {
      if (stopped || failedAtMs !== undefined || samples.length === 0) return;
      try {
        lastHeardMs = Math.max(lastHeardMs, Math.min(atMs, clock.now()));
        const heard = sampleAt(atMs) - samples.length;
        const goesOn = next.get(source);
        const at = goesOn === undefined || heard > goesOn + JITTER ? heard : goesOn;
        const end = at + samples.length;
        next.set(source, end);
        if (end > written + WINDOW) writeTo(end - WINDOW);
        for (let i = Math.max(0, written - at); i < samples.length; i += 1) {
          const place = (at + i) % WINDOW;
          mixed[place] = (mixed[place] as number) + (samples[i] as number) / 32768;
        }
      } catch (error) {
        failed(error);
      }
    },
    lostAtMs: () => (stopped ? lostAtStop : lostAtMs()),
    stop() {
      if (stopped) return;
      lostAtStop = lostAtMs();
      stopped = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      try {
        if (failedAtMs === undefined) {
          writeTo(Math.max(written, ...next.values()));
          append(encoder.finalize());
          fdatasyncSync(file);
        }
      } catch (error) {
        lostAtStop ??= clock.now();
        options.warn?.(error, 'the end of the sound of a meeting could not be written');
      } finally {
        closeSync(file);
      }
    },
  };
}
