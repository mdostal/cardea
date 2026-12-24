// The character's face wherever the operator UI shows it (PANT-3421): Talk, the live view, Characters and
// Assistants. A character with a 3D model is drawn live from it (face/LiveFace.tsx, loaded only then, as a
// chunk of its own); everything else is today's still picture (live/CharacterPanel.tsx), unchanged.
//
// - No model, or the model or its chunk still loading: the picture.
// - No WebGL, or a page too slow for 24 frames a second: the picture and a plain line saying so.
// - A model the listener refused: the picture and a line saying the model cannot be shown.
// - The meeting camera on (the live view of a meeting): the picture panel, which shows what the meeting sees.
import { lazy, Suspense, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import { useMediaQuery } from '../app/media';
import { useServices } from '../app/services';
import { CharacterPanel, LIVE_CAMERA_POLL_MS } from '../live/CharacterPanel';
import type { LiveFaceFailure } from './LiveFace';

const LiveFace = lazy(() => import('./LiveFace'));

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export const FACE_FALLBACK_LINES: Readonly<Record<LiveFaceFailure | 'refused', string>> = {
  webgl: 'This browser cannot draw the 3D face, so the picture is shown.',
  slow: 'The 3D face is too slow on this device, so the picture is shown.',
  model: 'The 3D model could not be read, so the picture is shown.',
  refused: 'The 3D model cannot be shown, so the picture is shown.',
};

const STATE_WORDS: Readonly<Record<string, string>> = {
  listening: 'listening',
  thinking: 'thinking',
  speaking: 'speaking',
  pleased: 'pleased',
  sorry: 'sorry',
  confused: 'not sure',
  goodbye: 'saying goodbye',
};

/** The model's bytes for `slug` when its character has one; null when it has none or it cannot be had. */
function useCharacterModel(slug: string): { model: ArrayBuffer | null; refused: boolean } {
  const { client } = useServices();
  const [found, setFound] = useState<{ slug: string; model: ArrayBuffer | null; refused: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // The gallery says whether there is a model, so a character without one costs no model request.
      const gallery = await client.call('character.gallery', { slug }, { signal });
      if (signal.aborted) return;
      if (gallery.kind !== 'done' || !gallery.data.profile?.models.length) {
        setFound({ slug, model: null, refused: false });
        return;
      }
      try {
        const model = await client.characterModel(slug, signal);
        if (!signal.aborted) setFound({ slug, model, refused: false });
      } catch (caught) {
        if (signal.aborted) return;
        const refused = caught instanceof OperationError && caught.code === 'model_refused';
        setFound({ slug, model: null, refused });
      }
    }
    load().catch(() => {
      if (!signal.aborted) setFound({ slug, model: null, refused: false });
    });
    return () => controller.abort();
  }, [client, slug]);
  return found?.slug === slug ? found : { model: null, refused: false };
}

export interface CharacterFaceProps {
  slug: string;
  state: string;
  /** The loudness of the character's audio playing on this page now (Talk by voice). */
  level?: () => number;
  /** Talk draws the face large beside the transcript; the other screens keep the panel's size. */
  size?: 'large' | 'panel';
  sessionId?: string;
  camera?: boolean | null;
  pollMs?: number;
}

export function CharacterFace({
  slug,
  state,
  level,
  size = 'panel',
  sessionId,
  camera = null,
  pollMs = LIVE_CAMERA_POLL_MS,
}: CharacterFaceProps) {
  const reduced = useMediaQuery(REDUCED_MOTION);
  const { model, refused } = useCharacterModel(slug);
  const [failed, setFailed] = useState<{ model: ArrayBuffer; why: LiveFaceFailure }>();
  const failure = failed && failed.model === model ? failed.why : undefined;
  const picture = <CharacterPanel slug={slug} state={state} sessionId={sessionId} camera={camera} pollMs={pollMs} />;
  const line = failure ? FACE_FALLBACK_LINES[failure] : refused ? FACE_FALLBACK_LINES.refused : null;
  if (camera === true || !model || failure) {
    if (!line) return picture;
    return (
      <div className="character-face-fallback" data-size={size}>
        {picture}
        <p className="character-face-note">{line}</p>
      </div>
    );
  }
  const words = STATE_WORDS[state];
  return (
    <div className="character-panel character-face" data-state={state} data-source="model" data-size={size}>
      <Suspense fallback={null}>
        <LiveFace
          model={model}
          state={state}
          level={level}
          reducedMotion={reduced}
          label={words ? `Character, ${words}` : 'Character'}
          onFailed={(why) => setFailed({ model, why })}
        />
      </Suspense>
      {words ? (
        <span className="character-state" role="status">
          {words[0]?.toUpperCase()}
          {words.slice(1)}
        </span>
      ) : null}
    </div>
  );
}
