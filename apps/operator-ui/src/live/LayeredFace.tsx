// The character's 2D face, moving (PANT-3430): its separate layers (body, eyes, brows, mouth shapes) picked from
// the shared face driver's pose, the same driver and control names the 3D face uses. The expression follows the
// conversation's state, the mouth follows the voice the page is playing (or speaks by itself while `speaking`
// when the page cannot hear it), and it blinks, looks about and moves its head a little. Under reduced motion
// only the expression and the mouth change.
import { useEffect, useRef, useState } from 'react';
import { createFaceDriver, type FaceDriver } from '../../../receptionist/src/character/live-face/driver';
import { type LayeredFrame, layeredFace } from '../../../receptionist/src/character/live-face/layered';
import { createVoiceAnalyser } from '../../../receptionist/src/character/live-face/voice';
import type { OperationOutput } from '../api/operations';
import { useMediaQuery } from '../app/media';
import { listeningNod, type PlayedSound, pretendVoice } from './face-motion';

type Layers = NonNullable<OperationOutput<'character.gallery'>['layers']>;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
/** Long enough for the driver to finish blending into a state, so the first frame already shows it. */
const SETTLE_MS = 1000;

export interface LayeredFaceProps {
  layers: Layers;
  /** Image id to a loaded image address; a layer not loaded yet is not drawn. */
  images: Map<string, string>;
  state: string;
  /** The picture's description, for the body layer. */
  alt: string;
  /** The voice this page is playing, as for the 3D face. */
  sound?: (() => PlayedSound | undefined) | undefined;
  /** Keeps it still, as for a person who asked for less motion. */
  calm?: boolean;
}

/** The variants of each part this character has, and whose image is loaded. */
function partsOf(layers: Layers, images: Map<string, string>) {
  const have = (set: Partial<Record<string, string>> | undefined) =>
    Object.entries(set ?? {})
      .filter(([, id]) => id !== undefined && images.has(id))
      .map(([name]) => name);
  return { eyes: have(layers.eyes), brows: have(layers.brows), mouth: have(layers.mouth) };
}

/** A new driver already settled into `state`, and its first frame. */
function settle(state: string, parts: ReturnType<typeof partsOf>, now: number) {
  const driver = createFaceDriver(Math.floor(Math.random() * 1e9) + 1);
  driver.setState(state);
  driver.update(now - SETTLE_MS);
  const pose = driver.update(now);
  // The first frame is still (no blink, no movement): the movements start with the next one.
  return { driver, frame: layeredFace(pose, parts, true) };
}

export function LayeredFace({ layers, images, state, alt, sound, calm = false }: LayeredFaceProps) {
  const reduced = useMediaQuery(REDUCED_MOTION) || calm;
  const parts = partsOf(layers, images);
  const latest = useRef({ state, sound, reduced, parts });
  latest.current = { state, sound, reduced, parts };
  const head = useRef<HTMLDivElement>(null);
  const eyes = useRef<HTMLImageElement>(null);
  const driver = useRef<FaceDriver>(undefined);
  const [frame, setFrame] = useState<Pick<LayeredFrame, 'eyes' | 'brows' | 'mouth'>>(() => {
    const first = settle(state, parts, performance.now());
    driver.current = first.driver;
    return first.frame;
  });

  useEffect(() => {
    let gone = false;
    let id = 0;
    const analyser = createVoiceAnalyser();
    const made = driver.current ?? createFaceDriver(Math.floor(Math.random() * 1e9) + 1);
    const tick = (now: number) => {
      if (gone) return;
      id = requestAnimationFrame(tick);
      const { state: wanted, sound: hear, reduced: calm, parts: have } = latest.current;
      made.setState(wanted);
      const played = hear?.();
      if (played) made.setVoice(analyser.analyse(played.samples, played.rate), now);
      else if (!hear && wanted === 'speaking') made.setVoice(pretendVoice(now), now);
      const pose = made.update(now);
      if (!calm) pose.pitch += listeningNod(wanted, now);
      const next = layeredFace(pose, have, calm);
      setFrame((before) =>
        before.eyes === next.eyes && before.brows === next.brows && before.mouth === next.mouth
          ? before
          : { eyes: next.eyes, brows: next.brows, mouth: next.mouth },
      );
      // The movement goes straight to the elements: nothing is drawn again for it.
      const box = head.current;
      if (box) {
        const height = box.clientHeight || 1;
        box.style.transform = `translate(${next.head.x * height}px, ${next.head.y * height}px) rotate(${next.head.roll}deg)`;
        if (eyes.current)
          eyes.current.style.transform = `translate(${next.gaze.x * height}px, ${next.gaze.y * height}px)`;
      }
    };
    id = requestAnimationFrame(tick);
    return () => {
      gone = true;
      cancelAnimationFrame(id);
    };
  }, []);

  const src = (set: Partial<Record<string, string>> | undefined, name: string | undefined) => {
    const id = name === undefined ? undefined : set?.[name];
    return id === undefined ? undefined : images.get(id);
  };
  const body = images.get(layers.body);
  const browSrc = src(layers.brows, frame.brows);
  const eyeSrc = src(layers.eyes, frame.eyes);
  const mouthSrc = src(layers.mouth, frame.mouth);
  return (
    <div ref={head} className="layered-face" data-eyes={frame.eyes} data-brows={frame.brows} data-mouth={frame.mouth}>
      {body && <img className="layer-body" src={body} alt={alt} />}
      {browSrc && <img className="layer-part layer-brows" src={browSrc} alt="" />}
      {eyeSrc && <img ref={eyes} className="layer-part layer-eyes" src={eyeSrc} alt="" />}
      {mouthSrc && <img className="layer-part layer-mouth" src={mouthSrc} alt="" />}
    </div>
  );
}
