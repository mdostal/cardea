import { useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useServices } from '../app/services';
import type { PlayedSound } from './face-motion';
import { LayeredFace } from './LayeredFace';
import { LiveFace } from './LiveFace';

type Gallery = OperationOutput<'character.gallery'>;
type FaceChoice = 'picture' | '2d' | '3d';

/**
 * How the assistant's face is drawn (PANT-3429): its own choice, or, from a listener that predates the choice,
 * the old rule: a 3D model when there is one, else the layered art, else the picture.
 */
function chosenFace(gallery: Gallery): FaceChoice {
  if (gallery.face) return gallery.face.chosen;
  return gallery.profile?.models[0] ? '3d' : gallery.layers ? '2d' : 'picture';
}

/**
 * The words for each state, as the meeting camera draws them (`apps/receptionist/src/character/cues.ts`,
 * PANT-2801). A character with one picture shows the same frame in every state, so the state is also
 * said in words: the operator sees what the people in the meeting see.
 */
const STATE_LABELS: Readonly<Record<string, string>> = {
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  pleased: 'Pleased',
  sorry: 'Sorry',
  confused: 'Not sure',
  goodbye: 'Goodbye',
};

/** The state badge over the picture; nothing at rest, and not announced: it changes with every turn. Caller text never reaches it: it is a fixed word. */
function StateBadge({ state }: { state: string }) {
  const label = STATE_LABELS[state];
  return label ? <span className="character-state">{label}</span> : null;
}

/** Movement by itself stops before five seconds (WCAG 2.2.2), unless a conversation runs. */
const REST_AFTER_MS = 4_500;

/** How often the live view asks for the camera copy; the meeting page makes one at most twice a second. */
export const LIVE_CAMERA_POLL_MS = 500;

/** Says where the picture comes from: the meeting's camera now, or the panel's own drawing. */
function SourceLabel({ live }: { live: boolean }) {
  return <span className="character-source">{live ? 'On camera now' : 'Drawn from its state'}</span>;
}

/**
 * The latest copy of the meeting camera while `camera` says there is one (s20-camera-mirror); undefined
 * otherwise. Held in state only: it is replaced by the next copy and never stored.
 */
function useLiveCamera(sessionId: string | undefined, camera: boolean, every: number): string | undefined {
  const { client } = useServices();
  const [frame, setFrame] = useState<string>();
  useEffect(() => {
    setFrame(undefined);
    if (!camera || !sessionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function next() {
      try {
        const src = await client.liveCamera(sessionId as string, signal);
        if (signal.aborted) return;
        setFrame(src ?? undefined);
      } catch {
        // A refused or broken copy leaves the drawing; the listener is not asked again for this view.
        if (!signal.aborted) setFrame(undefined);
        return;
      }
      timer = setTimeout(next, every);
    }
    void next();
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, sessionId, camera, every]);
  return frame;
}

export function CharacterPanel({
  slug,
  state,
  sessionId,
  camera = null,
  pollMs = LIVE_CAMERA_POLL_MS,
  sound,
  face: only,
  resting = false,
}: {
  slug: string;
  state: string;
  /** The conversation whose meeting camera may be shown; absent for a panel with no live picture. */
  sessionId?: string;
  /** From the stream's `media.available`: whether the conversation has a camera copy now. */
  camera?: boolean | null;
  /** How often the camera copy is asked for; the live view slows it under reduced motion. */
  pollMs?: number;
  /** The voice this page is playing, for the mouth of a character with a 3D model. */
  sound?: () => PlayedSound | undefined;
  /** No conversation runs: the face moves for a moment and then keeps still, beside text that is being read. */
  resting?: boolean;
  /** Draws this face whatever the assistant chose: the character page's own preview of its model. */
  face?: FaceChoice;
}) {
  const { client } = useServices();
  const [gallery, setGallery] = useState<Gallery>();
  const [images, setImages] = useState(new Map<string, string>());
  // A 3D face is drawn moving; the still stands in until it is drawn, or when it cannot be (WebGL lost, or
  // below the frame limit), and the call never waits for it.
  const [face, setFace] = useState<'opening' | 'drawn' | 'failed'>('opening');
  // A conversation is with whoever answers for the receptionist; the character page previews its own (PANT-3708).
  const answering = only === undefined;
  const live = useLiveCamera(sessionId, camera === true, pollMs);
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    setCalm(false);
    if (!resting) return;
    const timer = setTimeout(() => setCalm(true), REST_AFTER_MS);
    return () => clearTimeout(timer);
  }, [resting]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const result = await client.call('character.gallery', answering ? { slug, answering } : { slug }, { signal });
      if (signal.aborted || result.kind !== 'done') return;
      const data = result.data;
      setGallery(data);
      setFace('opening');
      // Load each distinct frame once for this session, including shared idle fallbacks and 2D layers.
      const ids = new Set(data.states.map((row) => row.image));
      if (data.background && !data.background.startsWith('#')) ids.add(data.background);
      if (data.layers && (only ?? chosenFace(data)) !== 'picture') {
        ids.add(data.layers.body);
        if (data.layers.eyes) for (const id of Object.values(data.layers.eyes)) if (id) ids.add(id);
        if (data.layers.brows) for (const id of Object.values(data.layers.brows)) if (id) ids.add(id);
        if (data.layers.mouth) for (const id of Object.values(data.layers.mouth)) if (id) ids.add(id);
      }
      for (const id of ids) {
        if (signal.aborted) return;
        const src = await client.characterImage(answering ? { slug, answering } : slug, id, signal).catch(() => null);
        if (src && !signal.aborted) setImages((previous) => new Map(previous).set(id, src));
      }
    }
    // A missing gallery or a disconnected listener must leave the transcript usable.
    load().catch(() => {});
    return () => controller.abort();
  }, [slug, client, only, answering]);
  if (live) {
    return (
      <div className="character-panel" data-state={state} data-source="camera">
        <img src={live} alt="Face on camera now" />
        <StateBadge state={state} />
        <SourceLabel live />
      </div>
    );
  }
  if (!gallery) return null;
  const frame = gallery.states.find((row) => row.state === state) ?? gallery.states.find((row) => row.state === 'idle');
  const background = gallery.background;
  const colour = background?.startsWith('#') ? background : undefined;
  const backdrop = background && images.get(background);

  const chosen = only ?? chosenFace(gallery);
  const model = chosen === '3d' ? gallery.profile?.models[0] : undefined;
  const moving = model !== undefined && face !== 'failed';
  // The picture never shows the layered art; 2D shows it, and so does a 3D face falling back.
  const layers = chosen === 'picture' ? undefined : gallery.layers;
  // Once the face is drawn the still under it goes; the backdrop stays, for a model has none of its own.
  const still =
    moving && face === 'drawn' ? null : (
      <Still gallery={gallery} layers={layers} state={state} images={images} sound={sound} calm={calm} />
    );
  const idle = images.get(frame?.image ?? '') ?? (layers && images.get(layers.body));
  if (!frame || (!idle && !moving)) return null;
  return (
    <div
      className="character-panel"
      data-state={state}
      data-source={moving && face === 'drawn' ? 'face' : 'drawing'}
      data-face={moving ? '3d' : layers && images.get(layers.body) ? '2d' : 'picture'}
      style={{ backgroundColor: colour }}
    >
      {backdrop && <img className="backdrop" src={backdrop} alt="" />}
      {still}
      {moving && (
        <LiveFace
          key="face"
          slug={slug}
          answering={answering}
          version={`${model.format}:${model.bytes}`}
          state={state}
          sound={sound}
          calm={calm}
          onDrawn={() => setFace('drawn')}
          onFail={() => setFace('failed')}
        />
      )}
      <StateBadge state={state} />
      {/* Only beside a real conversation is there a camera the picture could be mistaken for. */}
      {sessionId ? <SourceLabel live={false} /> : null}
      {model && face === 'failed' ? (
        <span className="live-face-note">
          The 3D face cannot be drawn here, so the {layers && images.get(layers.body) ? '2D face' : 'picture'} is shown.
        </span>
      ) : null}
    </div>
  );
}

/**
 * The character's own pictures for `state`: its 2D face moving from the layers when given (PANT-3430), or the
 * one picture.
 */
function Still({
  gallery,
  layers,
  state,
  images,
  sound,
  calm,
}: {
  gallery: Gallery;
  layers: Gallery['layers'];
  state: string;
  images: Map<string, string>;
  sound?: (() => PlayedSound | undefined) | undefined;
  calm: boolean;
}) {
  const frame = gallery.states.find((row) => row.state === state) ?? gallery.states.find((row) => row.state === 'idle');
  if (layers && images.get(layers.body)) {
    return (
      <LayeredFace
        layers={layers}
        images={images}
        state={state}
        alt={`Face ${frame?.state ?? state}`}
        sound={sound}
        calm={calm}
      />
    );
  }
  const src = frame && images.get(frame.image);
  return src ? <img key={frame.image} src={src} alt={`Face ${frame.state}`} /> : null;
}
