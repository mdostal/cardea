// Listening to the character live (s20-voice-listen): nothing plays and no audio element exists until
// the operator presses "Listen". "Stop", another call or leaving the screen ends playback. The voice is
// streamed from the operator listener (`GET /api/live/:session/voice`) and dropped as it plays; nothing
// is kept here. Call recording is a separate setting and this does not touch it.
//
// What is offered follows `media.available`: `voice:false` (a runtime that keeps its audio to itself)
// says "Not available for this call"; before the stream says anything, nothing is shown.
import { useEffect, useRef, useState } from 'react';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

export const VOICE_UNAVAILABLE = 'Not available for this call';
const VOICE_TYPE = 'audio/webm; codecs="opus"';
/** How far behind the newest audio playback may fall before it jumps to the live edge, in seconds. */
const LIVE_EDGE_S = 1;
/** Audio already played is dropped beyond this many seconds. */
const KEEP_S = 10;

const PROBLEMS = {
  unsupported: 'This browser cannot play the live voice.',
  failed: 'The live voice stopped.',
  ended: 'The voice ended with the call.',
} as const;
type Problem = keyof typeof PROBLEMS;

class Unsupported extends Error {}

function once(target: EventTarget, type: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    target.addEventListener(type, () => resolve(), { once: true });
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** Plays the stream into `audio` through MediaSource until it ends or `signal` aborts. */
async function play(
  audio: HTMLAudioElement,
  open: (signal: AbortSignal) => Promise<ReadableStream<Uint8Array<ArrayBuffer>>>,
  signal: AbortSignal,
) {
  if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(VOICE_TYPE)) throw new Unsupported();
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  audio.src = url;
  // Started right after the press, while the browser still counts the operator's gesture.
  audio.play().catch(() => {});
  await once(source, 'sourceopen', signal);
  const buffer = source.addSourceBuffer(VOICE_TYPE);
  buffer.mode = 'sequence';
  const reader = (await open(signal)).getReader();
  signal.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true });
  for (;;) {
    const { done, value } = await reader.read();
    if (done || signal.aborted) return;
    buffer.appendBuffer(value);
    await once(buffer, 'updateend', signal);
    if (buffer.buffered.length === 0) continue;
    const end = buffer.buffered.end(buffer.buffered.length - 1);
    if (end - audio.currentTime > LIVE_EDGE_S) audio.currentTime = Math.max(0, end - LIVE_EDGE_S / 2);
    const start = buffer.buffered.start(0);
    if (audio.currentTime - start > KEEP_S) {
      buffer.remove(start, audio.currentTime - KEEP_S / 2);
      await once(buffer, 'updateend', signal);
    }
  }
}

/** Mounted only while listening: owns the audio element and the stream, and ends both when it unmounts. */
function VoicePlayer({ sessionId, onEnd }: { sessionId: string; onEnd: (problem: Problem) => void }) {
  const { client } = useServices();
  const audio = useRef<HTMLAudioElement>(null);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    const controller = new AbortController();
    play(element, (signal) => client.liveVoice(sessionId, signal), controller.signal).then(
      () => {
        if (!controller.signal.aborted) ended.current('ended');
      },
      (error: unknown) => {
        if (!controller.signal.aborted) ended.current(error instanceof Unsupported ? 'unsupported' : 'failed');
      },
    );
    return () => {
      controller.abort();
      element.pause();
      element.removeAttribute('src');
    };
  }, [client, sessionId]);
  // biome-ignore lint/a11y/useMediaCaption: a live voice has no captions; the transcript beside it is the text
  return <audio ref={audio} className="voice-audio" data-voice-audio="" />;
}

export function VoiceListen({ sessionId, voice }: { sessionId: string; voice: boolean | null }) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (voice === null) return null;
  if (!voice) {
    return (
      <section className="voice-listen" aria-label="Voice" data-voice="unavailable">
        <p className="small">{VOICE_UNAVAILABLE}</p>
      </section>
    );
  }
  return (
    <section className="voice-listen" aria-label="Voice" data-voice={listening ? 'listening' : 'off'}>
      {listening ? (
        <>
          <Button data-control="voice-stop" variant="secondary" onClick={() => setListening(false)}>
            Stop
          </Button>
          <VoicePlayer
            sessionId={sessionId}
            onEnd={(why) => {
              setListening(false);
              setProblem(why);
            }}
          />
        </>
      ) : (
        <Button
          data-control="voice-listen"
          variant="secondary"
          onClick={() => {
            setProblem(null);
            setListening(true);
          }}
        >
          Listen
        </Button>
      )}
      {problem ? <StatusLine tone={problem === 'ended' ? 'info' : 'warn'}>{PROBLEMS[problem]}</StatusLine> : null}
    </section>
  );
}
