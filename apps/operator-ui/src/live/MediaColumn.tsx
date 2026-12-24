// The live panel's media column (s20-live-layout): the meeting picture on top, the character under it,
// "Listen" with a level meter for its voice, and a line saying who is not shown and why. Wide screens
// put it beside the transcript; narrow ones stack it above, collapsed until opened.
//
// Pictures and sound are live only: each is fetched from the operator listener with the bearer in the
// header (an `img` or `audio` address cannot carry it), held in memory, and replaced by the next one.
// A picture is shown from a blob URL that is revoked as soon as the next one is shown, so at most two
// are alive at once. Names from the meeting are outside text: drawn as text, never as HTML.
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { OperationsClient } from '../api/client';
import { useMediaQuery } from '../app/media';
import { useServices } from '../app/services';
import { CharacterFace } from '../face/CharacterFace';
import { LIVE_CAMERA_POLL_MS } from './CharacterPanel';
import type { SessionView } from './reduce';

/** How often the meeting picture is asked for; the meeting page makes one at most once a second. */
export const LIVE_ROOM_POLL_MS = 1_000;
/** With reduced motion, the latest picture is shown every 5 seconds instead (plan 4.4). */
export const REDUCED_MOTION_POLL_MS = 5_000;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export const VOICE_UNAVAILABLE = 'Not available for this call';
export const NOT_AVAILABLE = 'Not available for this kind of call';

/** Seats that can send a meeting picture at all (plan 4.5); others say it is not available. */
const ROOM_SEATS: readonly string[] = ['channel.meet-browser'];

/**
 * The latest picture from `load`, asked for every `every` ms, as a blob URL; undefined while there is
 * none or `load` is unset.
 * The URL a newer picture replaces is revoked right away, and the last one when the view goes.
 */
export function useBlobFrame(
  load: ((signal: AbortSignal) => Promise<Blob | null>) | undefined,
  every: number,
): string | undefined {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    setSrc(undefined);
    if (!load) return;
    const controller = new AbortController();
    const { signal } = controller;
    let shown: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (next: string | undefined) => {
      const old = shown;
      shown = next;
      setSrc(next);
      if (old !== undefined) URL.revokeObjectURL(old);
    };
    async function next() {
      try {
        const blob = await load?.(signal);
        if (signal.aborted) return;
        show(blob ? URL.createObjectURL(blob) : undefined);
      } catch {
        // A refused or broken picture is not asked for again in this view.
        if (!signal.aborted) show(undefined);
        return;
      }
      timer = setTimeout(next, every);
    }
    void next();
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      if (shown !== undefined) URL.revokeObjectURL(shown);
      shown = undefined;
    };
  }, [load, every]);
  return src;
}

function peopleLine(view: SessionView): string | null {
  const people = view.roomPeople;
  if (people === null || people.notAllowed === 0) return null;
  const n = people.notAllowed;
  return `${n} ${n === 1 ? 'person has' : 'people have'} not allowed their video`;
}

function RoomBox({ view, open, every }: { view: SessionView; open: boolean; every: number }) {
  const { client } = useServices();
  const sessionId = view.session.id;
  // Paused while the column is collapsed: a phone on a slow tunnel keeps its bandwidth for the stream.
  const load = useMemo(
    () => (view.room === true && open ? (signal: AbortSignal) => client.liveRoom(sessionId, signal) : undefined),
    [client, sessionId, view.room, open],
  );
  const src = useBlobFrame(load, every);
  const seat = view.session.channel?.id ?? '';
  let body: ReactNode;
  if (view.room === true) {
    body = src ? (
      <img src={src} alt="The meeting now" />
    ) : (
      <p className="media-note">Waiting for the meeting picture.</p>
    );
  } else if (ROOM_SEATS.includes(seat) && view.outcome === null) {
    body = <p className="media-note">The meeting picture is off. It is turned on in the meeting settings.</p>;
  } else {
    body = <p className="media-note">{NOT_AVAILABLE}</p>;
  }
  const line = view.room === true ? peopleLine(view) : null;
  const allowed = view.room === true ? (view.roomPeople?.allowed ?? []) : [];
  return (
    <section className="media-box media-room" aria-label="Meeting picture" data-available={view.room === true}>
      {body}
      {allowed.length > 0 ? (
        <p className="media-people">
          Shown:{' '}
          {allowed.map((name, i) => (
            <span key={name.text} className="media-name">
              {i > 0 ? ', ' : ''}
              {name.text}
            </span>
          ))}
        </p>
      ) : null}
      {line ? (
        <p className="media-people" role="status">
          {line}
        </p>
      ) : null}
    </section>
  );
}

/** Whether this browser can play a live WebM stream at all. */
function canStream(type: string): boolean {
  return typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type);
}

/**
 * Plays the live voice through `audio` from a MediaSource fed by the stream, and reports its loudness
 * (0 to 1) to `onLevel` ten times a second. Returns the stop.
 */
function playVoice(
  voice: { type: string; body: ReadableStream<Uint8Array> },
  audio: HTMLAudioElement,
  onLevel: (level: number) => void,
): () => void {
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  const reader = voice.body.getReader();
  let stopped = false;
  let context: AudioContext | undefined;
  let meter: ReturnType<typeof setInterval> | undefined;
  source.addEventListener(
    'sourceopen',
    () => {
      if (stopped) return;
      const buffer = source.addSourceBuffer(voice.type);
      // A late listener starts at a WebM cluster whose timestamp may be minutes into the call.
      buffer.mode = 'sequence';
      const updated = () => new Promise((resolve) => buffer.addEventListener('updateend', resolve, { once: true }));
      const pump = async () => {
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done || stopped) break;
          buffer.appendBuffer(value as Uint8Array<ArrayBuffer>);
          await updated();
          if (stopped || !buffer.buffered.length) continue;
          const end = buffer.buffered.end(buffer.buffered.length - 1);
          if (end - audio.currentTime > 1) audio.currentTime = Math.max(0, end - 0.5);
          // Drop played audio as we go so long meetings cannot fill the source buffer.
          if (audio.currentTime - buffer.buffered.start(0) > 10) {
            buffer.remove(buffer.buffered.start(0), audio.currentTime - 5);
            await updated();
          }
        }
        if (!stopped && source.readyState === 'open' && !buffer.updating) source.endOfStream();
      };
      pump().catch(() => {});
    },
    { once: true },
  );
  audio.src = url;
  void audio.play().catch(() => {});
  if (typeof AudioContext !== 'undefined') {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaElementSource(audio).connect(analyser);
    analyser.connect(context.destination);
    const samples = new Uint8Array(analyser.fftSize);
    meter = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
      onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
    }, 100);
  }
  return () => {
    stopped = true;
    if (meter !== undefined) clearInterval(meter);
    reader.cancel().catch(() => {});
    audio.pause();
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
    void context?.close().catch(() => {});
  };
}

function VoiceBox({ view, client }: { view: SessionView; client: OperationsClient }) {
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [level, setLevel] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const sessionId = view.session.id;

  useEffect(() => {
    setLevel(0);
    if (!on) return;
    const controller = new AbortController();
    let stop = () => {};
    setProblem(undefined);
    client.liveVoice(sessionId, controller.signal).then(
      (voice) => {
        if (controller.signal.aborted) return;
        if (voice === null) {
          setProblem('There is no voice to hear right now.');
          setOn(false);
        } else if (!canStream(voice.type) || !audio.current) {
          voice.body.cancel().catch(() => {});
          setProblem('This browser cannot play the live voice.');
          setOn(false);
        } else stop = playVoice(voice, audio.current, setLevel);
      },
      () => {
        if (controller.signal.aborted) return;
        setProblem('The voice could not be fetched.');
        setOn(false);
      },
    );
    return () => {
      controller.abort();
      stop();
    };
  }, [client, sessionId, on]);
  return (
    <section className="media-box media-voice" aria-label="Voice" data-available={true}>
      <button type="button" className="button" aria-pressed={on} onClick={() => setOn(!on)}>
        {on ? 'Stop' : 'Listen'}
      </button>
      <meter className="voice-level" aria-label="Voice level" min={0} max={1} value={on ? level : 0} />
      {/* biome-ignore lint/a11y/useMediaCaption: the transcript beside it is the caption */}
      {on && <audio ref={audio} hidden />}
      {problem ? <p className="media-note">{problem}</p> : null}
    </section>
  );
}

export function MediaColumn({ slug, view, wide }: { slug: string; view: SessionView; wide: boolean }) {
  const { client } = useServices();
  const reduced = useMediaQuery(REDUCED_MOTION);
  // Collapsed by default on a narrow screen; always open beside the transcript on a wide one.
  const [opened, setOpened] = useState(false);
  const open = wide || opened;
  const content = (
    <>
      <RoomBox view={view} open={open} every={reduced ? REDUCED_MOTION_POLL_MS : LIVE_ROOM_POLL_MS} />
      <CharacterFace
        slug={slug}
        state={view.characterState ?? 'idle'}
        sessionId={view.session.id}
        camera={view.camera}
        pollMs={reduced ? REDUCED_MOTION_POLL_MS : LIVE_CAMERA_POLL_MS}
      />
      {view.voice === true ? (
        <VoiceBox view={view} client={client} />
      ) : view.voice === false ? (
        <section className="media-box media-voice" aria-label="Voice" data-available={false}>
          <p className="media-note">{VOICE_UNAVAILABLE}</p>
        </section>
      ) : null}
    </>
  );
  if (wide) {
    return (
      <aside className="media-column" aria-label="Picture and voice">
        {content}
      </aside>
    );
  }
  return (
    <details
      className="media-column"
      aria-label="Picture and voice"
      open={opened}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>Picture and voice</summary>
      {content}
    </details>
  );
}
