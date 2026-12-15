import { useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';

type Gallery = OperationOutput<'character.gallery'>;
export function Character() {
  const { slug } = useSelection();
  const [revision, reload] = useState(0);
  if (!slug) return <EmptyState title="Character">Choose a receptionist first.</EmptyState>;
  return (
    <section className="stack">
      <header className="screen-head">
        <h1>Character</h1>
        <p className="muted">
          Choose an image to preview it. Approve each change in the terminal, then reload to see the installed images.
        </p>
        <Button variant="secondary" onClick={() => reload(revision + 1)}>
          Reload images
        </Button>
      </header>
      <Editor key={`${slug}:${revision}`} slug={slug} />
    </section>
  );
}

function Editor({ slug }: { slug: string }) {
  const { client } = useServices();
  const [gallery, setGallery] = useState<Gallery>();
  const [error, setError] = useState(false);
  const [images, setImages] = useState<Record<string, string>>({});
  const [choices, choose] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState<Record<string, string>>({});
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const result = await client.call('character.gallery', { slug }, { signal });
      if (result.kind === 'done' && !signal.aborted) setGallery(result.data);
    }
    load().catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [client, slug]);
  useEffect(() => {
    if (!gallery) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load(ids: Set<string>) {
      for (const image of ids) {
        if (signal.aborted) return;
        if (images[image]) continue;
        const result = await client.call('character.gallery', { slug, image }, { signal });
        if (signal.aborted) return;
        const preview = result.kind === 'done' && result.data.preview;
        if (!preview || !/^data:image\/(?:png|jpeg|webp);base64,/.test(preview)) throw new Error();
        setImages((old) => ({ ...old, [image]: preview }));
        return;
      }
    }
    load(new Set(gallery.states.map((row) => choices[row.state] ?? row.image))).catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [client, slug, gallery, choices, images]);

  async function request(state: string, image: string) {
    setBusy(true);
    try {
      const result = await client.call('character.place', { slug, state, image });
      if (result.kind === 'pending_approval') setRequests((old) => ({ ...old, [state]: result.approval.id }));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (error)
    return <p role="alert">Could not load or update the character. Check pending approvals and reload images.</p>;
  if (!gallery) return <p role="status">Loading character…</p>;
  if (!gallery.states.length)
    return (
      <EmptyState title="No character installed">Import a character from the terminal to assign images.</EmptyState>
    );
  return (
    <div className="character-grid">
      {gallery.states.map(({ state, image, fallback }) => {
        const selected = choices[state] ?? image;
        const changed = selected !== image || (fallback && choices[state] !== undefined);
        return (
          <article className="character-card stack" key={state}>
            <h2>{state}</h2>
            {images[selected] ? <img src={images[selected]} alt={state} /> : <p>Loading image…</p>}
            <span className="muted">{changed ? 'Preview' : fallback ? 'Uses idle' : 'Installed'}</span>
            <select
              className="field"
              aria-label={`Image for ${state}`}
              value={fallback && !changed ? '' : selected}
              disabled={busy || !!requests[state]}
              onChange={(e) => choose({ ...choices, [state]: e.target.value })}
            >
              {fallback && (
                <option value="" disabled>
                  Use idle
                </option>
              )}
              {gallery.images.map((id, i) => (
                <option value={id} key={id}>
                  Image {i + 1}
                  {id === image && !fallback ? ' (current)' : ''}
                </option>
              ))}
            </select>
            {requests[state] ? (
              <code>cardea approve {requests[state]}</code>
            ) : (
              <Button disabled={busy || !changed || !images[selected]} onClick={() => request(state, selected)}>
                Request change
              </Button>
            )}
          </article>
        );
      })}
    </div>
  );
}
