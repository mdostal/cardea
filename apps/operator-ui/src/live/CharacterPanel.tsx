import { useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useServices } from '../app/services';

type Gallery = OperationOutput<'character.gallery'>;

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

/** The state badge over the picture; nothing at rest. Caller text never reaches it: it is a fixed word. */
function StateBadge({ state }: { state: string }) {
  const label = STATE_LABELS[state];
  return label ? (
    <span className="character-state" role="status">
      {label}
    </span>
  ) : null;
}

export function CharacterPanel({ slug, state }: { slug: string; state: string }) {
  const { client } = useServices();
  const [gallery, setGallery] = useState<Gallery>();
  const [images, setImages] = useState(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const result = await client.call('character.gallery', { slug }, { signal });
      if (signal.aborted || result.kind !== 'done') return;
      const data = result.data;
      setGallery(data);
      // Load each distinct frame once for this session, including shared idle fallbacks and 2D layers.
      const ids = new Set(data.states.map((row) => row.image));
      if (data.background && !data.background.startsWith('#')) ids.add(data.background);
      if (data.layers) {
        ids.add(data.layers.body);
        if (data.layers.eyes) for (const id of Object.values(data.layers.eyes)) if (id) ids.add(id);
        if (data.layers.brows) for (const id of Object.values(data.layers.brows)) if (id) ids.add(id);
        if (data.layers.mouth) for (const id of Object.values(data.layers.mouth)) if (id) ids.add(id);
      }
      for (const id of ids) {
        if (signal.aborted) return;
        const src = await client.characterImage(slug, id, signal).catch(() => null);
        if (src && !signal.aborted) setImages((previous) => new Map(previous).set(id, src));
      }
    }
    // A missing gallery or a disconnected listener must leave the transcript usable.
    load().catch(() => {});
    return () => controller.abort();
  }, [slug, client]);
  if (!gallery) return null;
  const frame = gallery.states.find((row) => row.state === state) ?? gallery.states.find((row) => row.state === 'idle');
  const background = gallery.background;
  const colour = background?.startsWith('#') ? background : undefined;
  const backdrop = background && images.get(background);

  if (gallery.layers) {
    const bodySrc = images.get(gallery.layers.body);
    if (bodySrc) {
      const browKey =
        state === 'pleased' || state === 'confused'
          ? 'raised'
          : state === 'sorry' || state === 'thinking'
            ? 'furrowed'
            : 'neutral';
      const browId = gallery.layers.brows?.[browKey] ?? gallery.layers.brows?.neutral;
      const eyeKey = state === 'confused' || state === 'pleased' ? 'wide' : 'open';
      const eyeId = gallery.layers.eyes?.[eyeKey] ?? gallery.layers.eyes?.open;
      const mouthId =
        state === 'speaking'
          ? (gallery.layers.mouth?.D ?? gallery.layers.mouth?.A ?? gallery.layers.mouth?.X)
          : (gallery.layers.mouth?.X ?? gallery.layers.mouth?.A);
      const browSrc = browId ? images.get(browId) : undefined;
      const eyeSrc = eyeId ? images.get(eyeId) : undefined;
      const mouthSrc = mouthId ? images.get(mouthId) : undefined;
      return (
        <div className="character-panel" data-state={state} style={{ backgroundColor: colour }}>
          {backdrop && <img className="backdrop" src={backdrop} alt="" />}
          <img className="layer-body" src={bodySrc} alt={`Character ${frame?.state ?? state}`} />
          {browSrc && <img className="layer-part" src={browSrc} alt="" />}
          {eyeSrc && <img className="layer-part" src={eyeSrc} alt="" />}
          {mouthSrc && <img className="layer-part" src={mouthSrc} alt="" />}
          <StateBadge state={state} />
        </div>
      );
    }
  }

  const src = frame && images.get(frame.image);
  if (!src || !frame) return null;
  return (
    <div className="character-panel" data-state={state} style={{ backgroundColor: colour }}>
      {backdrop && <img className="backdrop" src={backdrop} alt="" />}
      <img key={frame.image} src={src} alt={`Character ${frame.state}`} />
      <StateBadge state={state} />
    </div>
  );
}
