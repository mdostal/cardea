// One running local capture (PANT-2762): the tracks of one start, each pushed to its own speech stream,
// and each final transcript attributed and handed on. `stop` closes every track and every speech stream
// before it returns: from then on nothing more is counted, transcribed or handed on, even when a source
// or a speech adapter still calls back.
//
// The session opens audio and nothing else. Whether it may (confirmation, notice, objection) is decided
// before it is made, and the notice is recorded before it is made (src/core/meetings-capture.ts).
//
// A speech stream that ends is opened again (PANT-3740): a provider closes a long one (Google after about ten
// minutes), and a meeting is longer than that. What is said in between is kept for a few seconds and heard by the
// next one, and words that were not yet a whole sentence are written down as they were.
import type { StreamingStt } from '../../contracts/meeting.js';
import { speakerOf } from './speakers.js';
import {
  CAPTURE_SAMPLE_RATE,
  type CapturedSegment,
  type CaptureSource,
  type CaptureStopReason,
  type CaptureStream,
  type CaptureTrack,
  type CaptureTrackSet,
  type Diarizer,
} from './types.js';

export interface CaptureSessionState {
  open: CaptureTrack[];
  samples: Record<CaptureTrack, number>;
  segments: number;
  transcribing: boolean;
  stopped: CaptureStopReason | null;
}

export interface CaptureSession {
  state(): CaptureSessionState;
  /** Closes every track and speech stream; a second stop does nothing. */
  stop(reason: CaptureStopReason): void;
}

export interface CaptureSessionOptions {
  tracks: CaptureTrackSet;
  source: CaptureSource;
  /** The speech adapter of the receptionist; absent, the tracks are opened and nothing is transcribed. */
  stt?: StreamingStt;
  diarizer: Diarizer;
  /** The names the meeting is known to have: the only names a remote speaker can be given. */
  participants: readonly string[];
  segment: (segment: CapturedSegment) => void;
  /** Every sample of every track, with when its last one was heard: the sound that is kept (PANT-4250). */
  sound?: (track: CaptureTrack, samples: Int16Array, atMs: number) => void;
  /** Called once, after the session stopped by itself (a track ended) or was stopped. */
  stopped: (reason: CaptureStopReason) => void;
  now?: () => number;
  /** Test seam: runs `run` after `ms` and returns what cancels it. */
  later?: (run: () => void, ms: number) => () => void;
}

/** The first wait before a speech stream that ended is opened again; it doubles up to the longest. */
export const REOPEN_FIRST_MS = 500;
export const REOPEN_LONGEST_MS = 30_000;
/** A stream that lasted this long worked: the next wait is the first one again. */
const WORKED_MS = 60_000;
/** The most sound kept for a stream that is being opened again. */
const KEPT_SAMPLES = 10 * CAPTURE_SAMPLE_RATE;

const laterByTimer = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

interface SpeechTrack {
  push(samples: Int16Array): void;
  /** Whether a stream is open now; false while one is waited for. */
  open(): boolean;
  /** Closes the stream; with `keep`, the words heard so far are handed on first. */
  close(keep: boolean): void;
}

/** One track's speech to text for the whole capture, over as many streams as that takes. */
function speechTrack(
  stt: StreamingStt,
  said: (words: string) => void,
  now: () => number,
  later: NonNullable<CaptureSessionOptions['later']>,
): SpeechTrack {
  let stream: ReturnType<StreamingStt> | undefined;
  let closed = false;
  let partial = '';
  let wait = REOPEN_FIRST_MS;
  let cancel: (() => void) | undefined;
  let kept: Int16Array[] = [];
  let keptSamples = 0;

  const flush = () => {
    const words = partial;
    partial = '';
    if (words !== '') said(words);
  };
  const open = () => {
    if (closed) return;
    cancel = undefined;
    const since = now();
    let ended = false;
    const failed = () => {
      if (ended || closed) return;
      ended = true;
      stream = undefined;
      flush();
      if (now() - since >= WORKED_MS) wait = REOPEN_FIRST_MS;
      cancel = later(open, wait);
      wait = Math.min(wait * 2, REOPEN_LONGEST_MS);
    };
    const made = stt(
      (text) => {
        if (ended || closed) return;
        partial = '';
        said(text);
      },
      failed,
      (words) => {
        if (!ended && !closed && words !== undefined) partial = words.trim();
      },
    );
    if (ended) return;
    stream = made;
    const held = kept;
    kept = [];
    keptSamples = 0;
    for (const chunk of held) stream?.push(chunk);
  };
  open();
  return {
    push(chunk) {
      if (closed) return;
      if (stream !== undefined) return stream.push(chunk);
      kept.push(chunk);
      keptSamples += chunk.length;
      while (keptSamples > KEPT_SAMPLES) keptSamples -= kept.shift()?.length ?? keptSamples;
    },
    open: () => stream !== undefined,
    close(keep) {
      if (closed) return;
      if (keep) flush();
      closed = true;
      cancel?.();
      stream?.close();
      stream = undefined;
      kept = [];
    },
  };
}

export const tracksOf = (set: CaptureTrackSet): CaptureTrack[] => (set === 'mic' ? ['mic'] : ['room', 'mic']);

export function openCaptureSession(options: CaptureSessionOptions): CaptureSession {
  const now = options.now ?? Date.now;
  const samples: Record<CaptureTrack, number> = { room: 0, mic: 0 };
  const streams = new Map<CaptureTrack, CaptureStream>();
  const later = options.later ?? laterByTimer;
  const speech = new Map<CaptureTrack, SpeechTrack>();
  let segments = 0;
  let stopped: CaptureStopReason | null = null;

  const stop = (reason: CaptureStopReason) => {
    if (stopped !== null) return;
    // Words not yet a whole sentence are kept at a stop, but never at an objection: those are dropped.
    const keep = reason !== 'objection' && reason !== 'removed';
    for (const track of speech.values()) track.close(keep);
    speech.clear();
    stopped = reason;
    for (const stream of streams.values()) stream.close();
    streams.clear();
    options.stopped(reason);
  };

  try {
    for (const track of tracksOf(options.tracks)) {
      if (options.stt !== undefined) {
        speech.set(
          track,
          speechTrack(
            options.stt,
            (text) => {
              const words = text.trim();
              if (stopped !== null || words === '') return;
              const atMs = now();
              segments += 1;
              options.segment({
                track,
                at: new Date(atMs).toISOString(),
                text: words,
                who: speakerOf(track, { text: words, atMs }, options.diarizer, options.participants),
              });
            },
            now,
            later,
          ),
        );
      }
      const stream = options.source.open(
        track,
        (chunk) => {
          if (stopped !== null) return;
          samples[track] += chunk.length;
          options.sound?.(track, chunk, now());
          speech.get(track)?.push(chunk);
        },
        () => stop('source_ended'),
      );
      if (stopped !== null) stream.close();
      else streams.set(track, stream);
    }
  } catch (error) {
    stop('source_ended');
    throw error;
  }

  return {
    state: () => ({
      open: [...streams.keys()],
      samples: { ...samples },
      segments,
      transcribing: [...speech.values()].some((track) => track.open()),
      stopped,
    }),
    stop,
  };
}
