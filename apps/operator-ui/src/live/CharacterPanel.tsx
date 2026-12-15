import { useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useServices } from '../app/services';

type Gallery = OperationOutput<'character.gallery'>;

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
      // Load each distinct frame once for this session, including shared idle fallbacks.
      const ids = new Set(data.states.map((row) => row.image));
      if (data.background && !data.background.startsWith('#')) ids.add(data.background);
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
  const src = frame && images.get(frame.image);
  if (!src || !frame) return null;
  const background = gallery.background;
  const colour = background?.startsWith('#') ? background : undefined;
  const backdrop = background && images.get(background);
  return (
    <div className="character-panel" style={{ backgroundColor: colour }}>
      {backdrop && <img className="backdrop" src={backdrop} alt="" />}
      <img key={frame.image} src={src} alt={`Character ${frame.state}`} />
    </div>
  );
}
