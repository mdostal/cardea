// The recording of a phone call on the call page (s7-recording-playback): an `<audio>` player whose
// audio comes from the operator listener's playback route, and a play position per transcript line.
//
// The audio is fetched with the bearer in the header (never a token in an address), on the first play
// only, into a blob URL that is revoked when the page goes. A line's place in the recording is its
// `at_ms` less the call's `audio_lead_ms`, the time from the start of the call to the start of the
// audio; the line playing is the last one whose place has been reached.
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { dropSound, takeSound } from './one-sound';

/** Seconds into the recording for a line `atMs` into the call; never before the start. */
export function recordingOffset(atMs: number, leadMs: number | null): number {
  return Math.max(0, atMs - (leadMs ?? 0)) / 1000;
}

export interface Playback {
  /** Plays the recording from `atMs` into the call, fetching it first if this is the first play. */
  playAt(atMs: number): void;
  /** Seconds into the recording, or null before the first play. */
  time: number | null;
  player: ReactElement;
}

type Audio = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; src: string } | { kind: 'failed'; why: string };

export function usePlayback(slug: string, id: string, leadMs: number | null): Playback {
  const { client } = useServices();
  const ref = useRef<HTMLAudioElement | null>(null);
  const [audio, setAudio] = useState<Audio>({ kind: 'idle' });
  const [time, setTime] = useState<number | null>(null);
  // Where to start once the audio is there; a newer play replaces it.
  const startAt = useRef<number | null>(null);
  const loading = useRef<AbortController | null>(null);

  // The call page keys this by call, so a fetch still running belongs to a page that has gone.
  useEffect(() => () => loading.current?.abort(), []);

  const pause = useCallback(() => ref.current?.pause(), []);
  useEffect(() => () => dropSound(pause), [pause]);

  useEffect(() => {
    if (audio.kind !== 'ready') return;
    return () => URL.revokeObjectURL(audio.src);
  }, [audio]);

  const start = useCallback((seconds: number) => {
    const element = ref.current;
    if (!element) return;
    // Before the audio's length is known, the browser keeps this as the place to start from.
    element.currentTime = seconds;
    setTime(seconds);
    element.play()?.catch(() => {
      // Playback blocked or stopped by the browser; the player's own controls still work.
    });
  }, []);

  useEffect(() => {
    if (audio.kind !== 'ready' || startAt.current === null) return;
    const seconds = startAt.current;
    startAt.current = null;
    start(seconds);
  }, [audio, start]);

  const playAt = useCallback(
    (atMs: number) => {
      const seconds = recordingOffset(atMs, leadMs);
      if (audio.kind === 'ready') return start(seconds);
      startAt.current = seconds;
      if (audio.kind === 'loading') return;
      const controller = new AbortController();
      loading.current = controller;
      setAudio({ kind: 'loading' });
      client.recording(slug, id, controller.signal).then(
        (blob) => !controller.signal.aborted && setAudio({ kind: 'ready', src: URL.createObjectURL(blob) }),
        (error: unknown) =>
          !controller.signal.aborted &&
          setAudio({
            kind: 'failed',
            why: error instanceof OperationError ? error.message : 'The recording could not be fetched.',
          }),
      );
    },
    [audio, client, slug, id, leadMs, start],
  );

  const player = (
    <section className="call-recording" aria-label="Recording">
      {audio.kind === 'ready' ? (
        // biome-ignore lint/a11y/useMediaCaption: a phone call has no captions; its transcript is on the page.
        <audio
          ref={ref}
          controls
          preload="auto"
          src={audio.src}
          aria-label="Call recording"
          onPlay={() => takeSound(pause)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        />
      ) : (
        <button type="button" disabled={audio.kind === 'loading'} onClick={() => playAt(leadMs ?? 0)}>
          {audio.kind === 'loading' ? 'Fetching the recording…' : 'Play recording'}
        </button>
      )}
      {audio.kind === 'failed' ? <StatusLine tone="warn">{audio.why}</StatusLine> : null}
    </section>
  );
  return { playAt, time, player };
}
