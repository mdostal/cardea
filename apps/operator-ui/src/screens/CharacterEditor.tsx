// Placing images on states and choosing the background (S9.32), inside a character's page on the
// Characters screen (PANT-3379). Each change is only asked for: it waits as a pending approval until the
// person approves it, here beside the image (D41, D110).
import { useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';

type Gallery = OperationOutput<'character.gallery'>;

export function CharacterEditor({ slug }: { slug: string }) {
  const [revision, reload] = useState(0);
  return (
    <section className="stack" aria-label="Images">
      <h2>Images</h2>
      <p className="muted">Choose an image to preview it. Each change is made once you approve it.</p>
      <Button variant="secondary" onClick={() => reload(revision + 1)}>
        Reload images
      </Button>
      <Editor key={`${slug}:${revision}`} slug={slug} onChanged={() => reload(revision + 1)} />
    </section>
  );
}

function Editor({ slug, onChanged }: { slug: string; onChanged(): void }) {
  const { client } = useServices();
  const [gallery, setGallery] = useState<Gallery>();
  const [error, setError] = useState(false);
  const [images, setImages] = useState<Record<string, string>>({});
  const [choices, choose] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState<Record<string, string>>({});
  const background = choices.background ?? gallery?.background;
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
        const preview = await client.characterImage(slug, image, signal);
        if (signal.aborted) return;
        if (!preview || !/^data:image\/(?:png|jpeg|webp);base64,/.test(preview)) throw new Error();
        setImages((old) => ({ ...old, [image]: preview }));
        return;
      }
    }
    const ids = new Set(gallery.states.map((row) => choices[row.state] ?? row.image));
    if (background && !background.startsWith('#')) ids.add(background);
    load(ids).catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [client, slug, gallery, choices, images, background]);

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
    <div className="stack">
      {gallery.profile && (
        <article className="character-card stack" aria-label="Character profile">
          <h2>Open-character profile</h2>
          <p className="muted">
            {gallery.profile.ai_labeled ? 'AI-labeled' : ''} · {gallery.profile.age}
            {gallery.layers ? ` · 2D layers (${gallery.profile.mouthShapes.length} mouth shapes)` : ''}
            {gallery.profile.models.length > 0
              ? ` · 3D models: ${gallery.profile.models.map((m) => m.format.toUpperCase()).join(', ')}`
              : ''}
          </p>
          {gallery.profile.wiki.length > 0 && (
            <p className="muted">Wiki pages: {gallery.profile.wiki.map((p) => p.title).join(', ')}</p>
          )}
        </article>
      )}
      <div className="character-grid">
        {background && (
          <article className="character-card stack">
            <h2>Background</h2>
            {background.startsWith('#') ? (
              <div className="colour-preview" style={{ backgroundColor: background }} />
            ) : images[background] ? (
              <img src={images[background]} alt="Background preview" />
            ) : (
              <p>Loading image…</p>
            )}
            <select
              className="field"
              aria-label="Background"
              value={background}
              disabled={busy || !!requests.background}
              onChange={(event) => choose({ ...choices, background: event.target.value })}
            >
              {gallery.backgrounds.map((id) => (
                <option key={id} value={id}>
                  {id.startsWith('#') ? `Colour ${id}` : `Image ${gallery.images.indexOf(id) + 1}`}
                  {id === gallery.background ? ' (current)' : ''}
                </option>
              ))}
            </select>
            {requests.background ? (
              <ApproveHere id={requests.background} label="background" onApproved={onChanged} onRefused={onChanged} />
            ) : (
              <Button
                disabled={
                  busy || background === gallery.background || (!background.startsWith('#') && !images[background])
                }
                onClick={() => request('background', background)}
              >
                Request background
              </Button>
            )}
          </article>
        )}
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
                <ApproveHere id={requests[state]} label={state} onApproved={onChanged} onRefused={onChanged} />
              ) : (
                <Button disabled={busy || !changed || !images[selected]} onClick={() => request(state, selected)}>
                  Request change
                </Button>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
