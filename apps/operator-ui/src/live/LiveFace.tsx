// The character's own 3D face, moving (PANT-3421): its expression follows the conversation's state, its mouth
// follows the voice the page is playing, and it blinks, looks about, breathes and nods. The still picture stays
// under it until the first frame is drawn, and comes back when the model cannot be drawn here.
import { useEffect, useRef, useState } from 'react';
import { createFaceDriver } from '../../../receptionist/src/character/live-face/driver';
import { createVoiceAnalyser } from '../../../receptionist/src/character/live-face/voice';
import type { OperationsClient } from '../api/client';
import { useMediaQuery } from '../app/media';
import { useServices } from '../app/services';
import { listeningNod, type PlayedSound, pretendVoice } from './face-motion';
import type { FaceScene } from './face-scene';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
/** Below this many frames a second the picture is made coarser once, then the still comes back. */
const SLOW_FPS = 12;
const MEASURE_MS = 2000;

/** The last model read, so going from rest to a conversation does not read many megabytes again. */
let kept: { client: OperationsClient; key: string; bytes: Promise<ArrayBuffer> } | undefined;

function modelBytes(client: OperationsClient, slug: string, version: string, answering: boolean): Promise<ArrayBuffer> {
  const key = `${slug} ${version} ${answering}`;
  if (kept?.client === client && kept.key === key) return kept.bytes;
  const bytes = client.characterModel(slug, new AbortController().signal, answering);
  kept = { client, key, bytes };
  bytes.catch(() => {
    if (kept?.bytes === bytes) kept = undefined;
  });
  return bytes;
}

export interface LiveFaceProps {
  slug: string;
  /** The model of the assistant that answers for `slug`, not the receptionist's own (PANT-3708). */
  answering?: boolean;
  /** Changes when the character's model does. */
  version: string;
  state: string;
  /**
   * The voice this page is playing: undefined from the function means silence. Without the function the page
   * cannot hear the voice, and the mouth moves by itself while the state is `speaking`.
   */
  sound?: (() => PlayedSound | undefined) | undefined;
  /** Keeps the head and the eyes still, as for a person who asked for less motion. */
  calm?: boolean;
  onDrawn(): void;
  /** The model cannot be drawn here: show the still. */
  onFail(): void;
}

export function LiveFace({
  slug,
  answering = false,
  version,
  state,
  sound,
  calm: still = false,
  onDrawn,
  onFail,
}: LiveFaceProps) {
  const { client } = useServices();
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useMediaQuery(REDUCED_MOTION) || still;
  const latest = useRef({ state, sound, reduced, onDrawn, onFail });
  latest.current = { state, sound, reduced, onDrawn, onFail };
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let gone = false;
    let scene: FaceScene | undefined;
    let frame = 0;
    let sizes: ResizeObserver | undefined;
    const stop = () => {
      gone = true;
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      element.removeEventListener('webglcontextlost', fail);
      scene?.dispose();
      scene = undefined;
    };
    const fail = () => {
      if (gone) return;
      stop();
      latest.current.onFail();
    };

    void (async () => {
      const [bytes, { openFaceScene }] = await Promise.all([
        modelBytes(client, slug, version, answering),
        import('./face-scene'),
      ]);
      if (gone) return;
      const opened = await openFaceScene(element, bytes);
      if (gone) return opened.dispose();
      scene = opened;
      element.addEventListener('webglcontextlost', fail);
      let ratio = Math.min(window.devicePixelRatio || 1, 2);
      const fit = () => opened.resize(Math.max(element.clientWidth, 1), Math.max(element.clientHeight, 1), ratio);
      fit();
      sizes = new ResizeObserver(fit);
      sizes.observe(element);

      const driver = createFaceDriver(Math.floor(Math.random() * 1e9) + 1);
      const analyser = createVoiceAnalyser();
      let first = true;
      let since = 0;
      let frames = 0;
      let before = 0;
      const tick = (now: number) => {
        if (gone) return;
        frame = requestAnimationFrame(tick);
        const { state: wanted, sound: hear, reduced: calm } = latest.current;
        driver.setState(wanted);
        const played = hear?.();
        if (played) driver.setVoice(analyser.analyse(played.samples, played.rate), now);
        else if (!hear && wanted === 'speaking') driver.setVoice(pretendVoice(now), now);
        const pose = driver.update(now);
        pose.pitch += listeningNod(wanted, now);
        if (calm) {
          // Reduced motion: the expression and the mouth say what is happening; nothing else moves.
          Object.assign(pose, { yaw: 0, pitch: 0, roll: 0 });
          Object.assign(pose.weights, { blink: 0, lookLeft: 0, lookRight: 0, lookUp: 0, lookDown: 0 });
        }
        opened.draw(pose, now, calm);
        if (first) {
          first = false;
          setDrawn(true);
          latest.current.onDrawn();
        }
        // A hidden tab stops asking for frames; a gap like that starts the count again.
        if (since === 0 || now - before > 500) {
          since = now;
          frames = 0;
        } else frames += 1;
        before = now;
        if (now - since >= MEASURE_MS) {
          const fps = (frames * 1000) / (now - since);
          since = now;
          frames = 0;
          if (fps < SLOW_FPS) {
            if (ratio <= 0.75) return fail();
            ratio = ratio > 1 ? 1 : 0.75;
            fit();
          }
        }
      };
      frame = requestAnimationFrame(tick);
    })().catch(fail);
    return stop;
  }, [client, slug, version, answering]);

  return <canvas ref={canvas} className="live-face" data-drawn={drawn} role="img" aria-label={`Face ${state}`} />;
}
