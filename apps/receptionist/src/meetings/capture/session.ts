// One running local capture (PANT-2762): the tracks of one start, each pushed to its own speech stream,
// and each final transcript attributed and handed on. `stop` closes every track and every speech stream
// before it returns: from then on nothing more is counted, transcribed or handed on, even when a source
// or a speech adapter still calls back.
//
// The session opens audio and nothing else. Whether it may (confirmation, notice, objection) is decided
// before it is made, and the notice is recorded before it is made (src/core/meetings-capture.ts).
import type { StreamingStt } from '../../contracts/meeting.js';
import { speakerOf } from './speakers.js';
import type {
  CapturedSegment,
  CaptureSource,
  CaptureStopReason,
  CaptureStream,
  CaptureTrack,
  CaptureTrackSet,
  Diarizer,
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
  /** Called once, after the session stopped by itself (a track ended) or was stopped. */
  stopped: (reason: CaptureStopReason) => void;
  now?: () => number;
}

export const tracksOf = (set: CaptureTrackSet): CaptureTrack[] => (set === 'mic' ? ['mic'] : ['room', 'mic']);

export function openCaptureSession(options: CaptureSessionOptions): CaptureSession {
  const now = options.now ?? Date.now;
  const samples: Record<CaptureTrack, number> = { room: 0, mic: 0 };
  const streams = new Map<CaptureTrack, CaptureStream>();
  const speech = new Map<CaptureTrack, { push(samples: Int16Array): void; close(): void }>();
  let segments = 0;
  let stopped: CaptureStopReason | null = null;

  const stop = (reason: CaptureStopReason) => {
    if (stopped !== null) return;
    stopped = reason;
    for (const stream of streams.values()) stream.close();
    streams.clear();
    for (const stream of speech.values()) stream.close();
    speech.clear();
    options.stopped(reason);
  };

  try {
    for (const track of tracksOf(options.tracks)) {
      if (options.stt !== undefined) {
        speech.set(
          track,
          options.stt(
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
            // A speech stream that fails leaves the track open; the status says nothing is transcribed.
            () => speech.delete(track),
          ),
        );
      }
      const stream = options.source.open(
        track,
        (chunk) => {
          if (stopped !== null) return;
          samples[track] += chunk.length;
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
      transcribing: speech.size > 0,
      stopped,
    }),
    stop,
  };
}
