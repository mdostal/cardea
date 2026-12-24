// The Characters screen (PANT-3379): each assistant with the character it wears, the library of
// characters, and a page per character with its expressions, background, personality and voice.
//
// Match wearers by library id. Keep the accessible receptionist alias for scoped browser calls.
// Names, manner and licence text are operator text: they come back under `untrusted` and are shown only as
// text (D38, D47). Placing an image stays a pending approval (D41); giving a character to an assistant
// is its own story (s20-give-to-assistant).
import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import type { OperationOutput, Untrusted, UntrustedText as UntrustedValue } from '../api/operations';
import { untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { UntrustedText } from '../components/UntrustedText';
import { CharacterEditor } from './CharacterEditor';
import { CharacterVoices, type OwnVoice } from './CharacterVoices';
import { FlayrAccount } from './FlayrAccount';

type Gallery = OperationOutput<'character.gallery'>;
type Show = OperationOutput<'character.show'>;

/** How long "Play states" shows each state. */
export const STATE_STEP_MS = 800;

interface AssistantRow {
  slug: string;
  name?: UntrustedValue;
  meetingName?: UntrustedValue;
  tone?: UntrustedValue;
  bio?: UntrustedValue;
  character: string | null;
  voice: OwnVoice | null;
  roles: { role: string; audience: string; default: boolean }[];
}

interface CharacterRow {
  slug: string;
  show: Show;
  untrusted: Untrusted;
  gallery?: Gallery;
}

/** The outside text at `path`, from the envelope, or from `data` when a fake left it there. */
function textAt(untrusted: Untrusted, path: string, value: unknown): UntrustedValue | undefined {
  const outside = untrustedAt(untrusted, path);
  if (outside) return outside;
  return typeof value === 'string' && value !== '' ? { text: value, source: 'operator', truncated: false } : undefined;
}

function assistantRows(data: OperationOutput<'assistants.list'>, untrusted: Untrusted): AssistantRow[] {
  return data.assistants.map((a, i) => {
    const at = (field: string, value: unknown) => textAt(untrusted, `assistants[${i}].${field}`, value);
    const voice = at('voice.voice', a.voice?.voice);
    return {
      slug: a.slug,
      name: at('name', a.name),
      meetingName: at('meeting_name', a.meeting_name),
      tone: at('tone', a.tone),
      bio: at('bio', a.bio),
      character: a.character,
      voice: voice
        ? { assistant: a.slug, voice: voice.text, provider: at('voice.provider', a.voice?.provider)?.text ?? null }
        : null,
      roles: a.roles,
    };
  });
}

/** Where a character came from, by the adapter that imported it. */
function sourceLabel(adapter: string | null): string {
  if (adapter === 'default') return 'Default';
  if (adapter?.includes('flayr')) return 'Flayr';
  return 'Folder';
}

function dateLabel(iso: string | null): string {
  if (!iso) return 'Date not recorded';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Date not recorded' : date.toLocaleDateString();
}

function idleImage(gallery: Gallery | undefined): string | undefined {
  return gallery?.states.find((row) => row.state === 'idle')?.image ?? gallery?.states[0]?.image;
}

/** The assistants, and every installed character with its gallery. */
function useCharacters() {
  const { client } = useServices();
  const [assistants, setAssistants] = useState<AssistantRow[]>();
  const [characters, setCharacters] = useState<CharacterRow[]>();
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const listed = await client.call('assistants.list', {}, { signal });
      if (listed.kind === 'done' && !signal.aborted) setAssistants(assistantRows(listed.data, listed.untrusted));
      const receptionists = await client.call('receptionist.list', {}, { signal });
      if (receptionists.kind !== 'done') return;
      const rows: CharacterRow[] = [];
      for (const { slug } of receptionists.data.receptionists) {
        const shown = await client.call('character.show', { slug }, { signal });
        if (shown.kind !== 'done' || !shown.data.installed) continue;
        if (shown.data.id && rows.some((row) => row.show.id === shown.data.id)) continue;
        const gallery = await client.call('character.gallery', { slug }, { signal });
        rows.push({
          slug,
          show: shown.data,
          untrusted: shown.untrusted,
          gallery: gallery.kind === 'done' ? gallery.data : undefined,
        });
      }
      if (!signal.aborted) setCharacters(rows);
    }
    load().catch(() => {
      if (!signal.aborted) setProblem(true);
    });
    return () => controller.abort();
  }, [client]);
  return { assistants, characters, problem };
}

export function Characters() {
  const { id } = useParams<{ id?: string }>();
  return id ? <CharacterPage slug={id} /> : <Overview />;
}

function Overview() {
  const { assistants, characters, problem } = useCharacters();

  return (
    <section className="stack">
      <header className="screen-head">
        <h1>Characters</h1>
        <p className="muted">
          Each assistant wears a character: its look on a meeting camera and its voice. Open a character to see its
          expressions and hear it.
        </p>
      </header>
      {problem && <p role="alert">Could not load the characters. Reload the page to try again.</p>}
      <section className="stack" aria-label="Assistants">
        <h2>Assistants</h2>
        {!assistants && !problem && <p role="status">Loading assistants…</p>}
        {assistants?.length === 0 && <p className="muted">No assistants yet.</p>}
        <div className="character-grid">
          {assistants?.map((a) => {
            const worn = a.character && characters?.find((c) => c.show.id === a.character);
            return (
              <article className="character-card stack" key={a.slug} aria-label={`Assistant ${a.slug}`}>
                {worn && <Still slug={worn.slug} image={idleImage(worn.gallery)} />}
                <h3>{a.name ? <UntrustedText inline {...a.name} label="Name" /> : a.slug}</h3>
                {a.meetingName && <UntrustedText inline {...a.meetingName} label="Meeting name" />}
                <p className="muted">
                  {a.roles.length === 0
                    ? 'Holds no role'
                    : `Roles: ${a.roles.map((r) => `${r.role}${r.default ? '' : ' (allowed)'}`).join(', ')}`}
                </p>
                {worn ? (
                  <Link href={`/characters/${encodeURIComponent(worn.slug)}`}>Character: {worn.slug}</Link>
                ) : a.character ? (
                  <p>Character: {a.character}</p>
                ) : (
                  <p className="muted">Wears no character</p>
                )}
              </article>
            );
          })}
        </div>
      </section>
      <section className="stack" aria-label="Library">
        <h2>Library</h2>
        {!characters && !problem && <p role="status">Loading characters…</p>}
        {characters?.length === 0 && (
          <EmptyState title="No characters yet">Import a character from the terminal.</EmptyState>
        )}
        <div className="character-grid">
          {characters?.map((c) => {
            const wearers = (assistants ?? []).filter((a) => a.character !== null && a.character === c.show.id);
            return (
              <article className="character-card stack" key={c.slug} aria-label={`Character ${c.slug}`}>
                <Still slug={c.slug} image={idleImage(c.gallery)} />
                <h3>
                  <Link href={`/characters/${encodeURIComponent(c.slug)}`}>
                    {textAt(c.untrusted, 'name', c.show.name)?.text ?? c.slug}
                  </Link>
                </h3>
                <p className="muted">
                  {sourceLabel(c.show.adapter)} · {dateLabel(c.show.imported_at)}
                </p>
                <p>
                  Worn by: {wearers.length === 0 ? 'nobody' : wearers.map((a) => a.name?.text ?? a.slug).join(', ')}
                </p>
                <Consent show={c.show} untrusted={c.untrusted} />
              </article>
            );
          })}
        </div>
      </section>
      <FlayrAccount />
    </section>
  );
}

/** The licence and likeness consent (PANT-2894), as the character sheet states them. */
function Consent({ show, untrusted }: { show: Show; untrusted: Untrusted }) {
  const licence = show.sheet?.licence;
  const likeness = show.sheet?.likeness;
  const holder = textAt(untrusted, 'sheet.licence.holder', licence?.holder);
  const consent = textAt(untrusted, 'sheet.likeness.consent_ref', likeness?.consent_ref);
  return (
    <dl className="muted">
      <dt>Licence</dt>
      <dd>
        {licence ? (
          <>
            {holder ? <UntrustedText inline {...holder} label="Licence holder" /> : null}
            {licence.live_agent_use ? ' · live agent use allowed' : ' · live agent use not granted'}
          </>
        ) : (
          'Not stated'
        )}
      </dd>
      <dt>Likeness</dt>
      <dd>
        {!likeness ? (
          'Not stated'
        ) : likeness.real_person ? (
          <>
            A real person · consent: {consent ? <UntrustedText inline {...consent} label="Consent record" /> : 'none'}
          </>
        ) : (
          'Not a real person'
        )}
      </dd>
    </dl>
  );
}

/** One image of a character, loaded from the operator listener as a data URL. */
function Still({ slug, image, alt = 'Idle' }: { slug: string; image?: string; alt?: string }) {
  const { client } = useServices();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!image) return;
    const controller = new AbortController();
    client
      .characterImage(slug, image, controller.signal)
      .then((preview) => {
        if (!controller.signal.aborted && /^data:image\/(?:png|jpeg|webp);base64,/.test(preview)) setSrc(preview);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [client, slug, image]);
  if (!image) return null;
  return src ? <img src={src} alt={`${alt} still of ${slug}`} /> : <p className="muted">Loading image…</p>;
}

function CharacterPage({ slug }: { slug: string }) {
  const { client } = useServices();
  const [show, setShow] = useState<{ data: Show; untrusted: Untrusted }>();
  const [gallery, setGallery] = useState<Gallery>();
  const [wearers, setWearers] = useState<AssistantRow[]>([]);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // Each part shows on its own: a page without its sheet still has its expressions and editor.
      const [shown, images, listed] = await Promise.allSettled([
        client.call('character.show', { slug }, { signal }),
        client.call('character.gallery', { slug }, { signal }),
        client.call('assistants.list', {}, { signal }),
      ]);
      if (signal.aborted) return;
      if (shown.status === 'fulfilled' && shown.value.kind === 'done')
        setShow({ data: shown.value.data, untrusted: shown.value.untrusted });
      if (images.status === 'fulfilled' && images.value.kind === 'done') setGallery(images.value.data);
      const characterId = shown.status === 'fulfilled' && shown.value.kind === 'done' ? shown.value.data.id : null;
      if (listed.status === 'fulfilled' && listed.value.kind === 'done')
        setWearers(
          assistantRows(listed.value.data, listed.value.untrusted).filter(
            (a) => a.character !== null && a.character === characterId,
          ),
        );
      if ([shown, images, listed].some((part) => part.status === 'rejected')) setProblem(true);
    }
    void load();
    return () => controller.abort();
  }, [client, slug]);
  const name = show ? textAt(show.untrusted, 'name', show.data.name) : undefined;
  return (
    <section className="stack">
      <header className="screen-head">
        <Link href="/characters">All characters</Link>
        <h1>{name ? <UntrustedText inline {...name} label="Character" /> : `Character of ${slug}`}</h1>
        {show?.data.installed && (
          <p className="muted">
            {sourceLabel(show.data.adapter)} · {dateLabel(show.data.imported_at)}
          </p>
        )}
      </header>
      {problem && <p className="muted">Could not load all of this character's details.</p>}
      {gallery && gallery.states.length > 0 && <Expressions slug={slug} gallery={gallery} />}
      {show?.data.installed && <Details slug={slug} show={show.data} untrusted={show.untrusted} wearers={wearers} />}
      <CharacterEditor slug={slug} />
      <CharacterVoices key={slug} slug={slug} own={wearers.flatMap((a) => (a.voice ? [a.voice] : []))} />
    </section>
  );
}

/** The expressions per state as a strip; "Play states" steps through them in order. */
function Expressions({ slug, gallery }: { slug: string; gallery: Gallery }) {
  const [current, setCurrent] = useState<number>();
  const states = gallery.states;
  useEffect(() => {
    if (current === undefined) return;
    const timer = setTimeout(() => setCurrent(current + 1 < states.length ? current + 1 : undefined), STATE_STEP_MS);
    return () => clearTimeout(timer);
  }, [current, states.length]);
  const playing = current !== undefined ? states[current] : undefined;
  return (
    <section className="stack" aria-label="Expressions">
      <h2>Expressions</h2>
      <Button variant="secondary" disabled={current !== undefined} onClick={() => setCurrent(0)}>
        {current !== undefined ? 'Playing…' : 'Play states'}
      </Button>
      <p role="status" aria-live="polite">
        {playing ? `Now: ${playing.state}` : ''}
      </p>
      <ol className="character-grid">
        {states.map((row, index) => (
          <li
            className="character-card stack"
            key={row.state}
            aria-current={index === current ? 'step' : undefined}
            data-state={row.state}
          >
            <h3>{row.state}</h3>
            <Still slug={slug} image={row.image} alt={row.state} />
            {row.fallback && <span className="muted">Shown with the idle image</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Details({
  slug,
  show,
  untrusted,
  wearers,
}: {
  slug: string;
  show: Show;
  untrusted: Untrusted;
  wearers: AssistantRow[];
}) {
  const sheet = (field: 'tagline' | 'look' | 'pronouns') => textAt(untrusted, `sheet.${field}`, show.sheet?.[field]);
  const lines = (['tagline', 'look', 'pronouns'] as const).flatMap((field) => {
    const text = sheet(field);
    return text ? [{ field, text }] : [];
  });
  return (
    <section className="stack" aria-label="Personality and look">
      <h2>Personality</h2>
      {lines.length === 0 && wearers.every((a) => !a.tone && !a.bio) && <p className="muted">No personality text.</p>}
      {lines.map(({ field, text }) => (
        <UntrustedText key={field} {...text} label={`Character ${field}, untrusted data`} />
      ))}
      {wearers.map((a) => (
        <div className="stack" key={a.slug}>
          {a.tone && <UntrustedText {...a.tone} label={`${a.slug}'s tone, untrusted data`} />}
          {a.bio && <UntrustedText {...a.bio} label={`${a.slug}'s bio, untrusted data`} />}
        </div>
      ))}
      <h2>Background</h2>
      <p className="muted">{show.defaultBackground ?? 'None set'}</p>
      {show.models.length > 0 && (
        <>
          <h2>3D model</h2>
          <p className="muted">
            {show.models.map((m) => `${m.format.toUpperCase()} (${Math.ceil(m.bytes / 1024)} KB)`).join(', ')}. The live
            face is drawn on the meeting camera; {slug} has no still render of the model yet.
          </p>
        </>
      )}
      <h2>Licence and consent</h2>
      <Consent show={show} untrusted={untrusted} />
    </section>
  );
}
