// The Characters screen (PANT-3379): each assistant with the character it wears, the library of
// characters, and a page per character with its expressions, background, personality and voice.
//
// Match wearers by library id. Keep the accessible receptionist alias for scoped browser calls.
// Names, manner and licence text are operator text: they come back under `untrusted` and are shown only as
// text (D38, D47). Placing an image stays a pending approval (D41).
//
// "Change" on an assistant and "Wear this" on a character open one chooser (PANT-3380): the assistant's meeting name
// and opening line with the character it wears now and the new one, side by side. Confirming only asks:
// `assistants.set` waits for `cardea approve` (or Approve here, D110), and a call in progress keeps its character.
//
// Each wearer's face (PANT-3429) is chosen on the character's page: the still picture, 2D or 3D, the same on the
// Talk page and the meeting camera. A face the character has no files for is shown unavailable, with the reason.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { OperationError } from '../api/client';
import type {
  FaceChoice,
  FaceOption,
  OperationInput,
  OperationOutput,
  Untrusted,
  UntrustedText as UntrustedValue,
} from '../api/operations';
import { untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { UntrustedText } from '../components/UntrustedText';
import { customizePath } from '../customize/paths';
import { CharacterEditor } from './CharacterEditor';
import { CharacterVoices, type OwnVoice } from './CharacterVoices';
import { FlayrAccount } from './FlayrAccount';
import { RefreshFromFlayr } from './FlayrCharacters';
import { MovingFace } from './MovingFace';
import { openingLine } from './opening-line';

type Gallery = OperationOutput<'character.gallery'>;
type Show = OperationOutput<'character.show'>;
type FaceOptions = FaceOption[];
type Face = FaceChoice;

/** How long "Play states" shows each state. */
export const STATE_STEP_MS = 800;

export interface AssistantRow {
  slug: string;
  name?: UntrustedValue;
  meetingName?: UntrustedValue;
  tone?: UntrustedValue;
  bio?: UntrustedValue;
  character: string | null;
  voice: OwnVoice | null;
  roles: { role: string; audience: string; default: boolean }[];
  /** How its face is drawn, and what each face needs; absent from a listener that predates the choice. */
  face?: Face;
  faces?: FaceOptions;
  /**
   * What `assistants.set` stores for it now, sent back unchanged with a new character. Undefined when a field came
   * back cut short: sending it would store it cut short.
   */
  stored?: OperationInput<'assistants.set'>;
}

interface CharacterRow {
  slug: string;
  show: Show;
  untrusted: Untrusted;
  gallery?: Gallery;
}

/** A library character that no receptionist's own assistant wears: it has a card, and no page of its own. */
interface OtherCharacter {
  id: string;
  name: string;
  adapter: string;
  image?: string;
}

/** The outside text at `path`, from the envelope, or from `data` when a fake left it there. */
function textAt(untrusted: Untrusted, path: string, value: unknown): UntrustedValue | undefined {
  const outside = untrustedAt(untrusted, path);
  if (outside) return outside;
  return typeof value === 'string' && value !== '' ? { text: value, source: 'operator', truncated: false } : undefined;
}

export function assistantRows(data: OperationOutput<'assistants.list'>, untrusted: Untrusted): AssistantRow[] {
  return data.assistants.map((a, i) => {
    const at = (field: string, value: unknown) => textAt(untrusted, `assistants[${i}].${field}`, value);
    const voice = at('voice.voice', a.voice?.voice);
    const name = at('name', a.name);
    const kept = {
      tone: at('tone', a.tone),
      bio: at('bio', a.bio),
      meeting_name: at('meeting_name', a.meeting_name),
      voice,
      voice_provider: at('voice.provider', a.voice?.provider),
      voice_model: at('voice.model', a.voice?.model),
      voice_instructions: at('voice.instructions', a.voice?.instructions),
    };
    const whole = name !== undefined && [name, ...Object.values(kept)].every((field) => field?.truncated !== true);
    const stored = whole
      ? {
          assistant: a.slug,
          name: name.text,
          ...Object.fromEntries(Object.entries(kept).flatMap(([key, field]) => (field ? [[key, field.text]] : []))),
        }
      : undefined;
    return {
      slug: a.slug,
      name,
      meetingName: kept.meeting_name,
      tone: kept.tone,
      bio: kept.bio,
      character: a.character,
      voice: voice ? { assistant: a.slug, voice: voice.text, provider: kept.voice_provider?.text ?? null } : null,
      roles: a.roles,
      ...(a.face && a.faces ? { face: a.face, faces: a.faces } : {}),
      stored,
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
  const [others, setOthers] = useState<OtherCharacter[]>();
  const [brands, setBrands] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const listed = await client.call('assistants.list', {}, { signal });
      if (listed.kind === 'done' && !signal.aborted) setAssistants(assistantRows(listed.data, listed.untrusted));
      const receptionists = await client.call('receptionist.list', {}, { signal });
      if (receptionists.kind !== 'done') return;
      // Whom each receptionist answers for, said in its opening line.
      const named = receptionists.data.receptionists.flatMap(({ slug }, i) => {
        const brand = untrustedAt(receptionists.untrusted, `receptionists[${i}].brand`)?.text;
        return brand ? [[slug, brand] as const] : [];
      });
      if (!signal.aborted) setBrands(Object.fromEntries(named));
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
      // The rest of the library: a face no receptionist's own assistant wears, so none of the above names it.
      const library = await client.call('character.list', {}, { signal }).catch(() => undefined);
      if (library?.kind !== 'done') {
        if (!signal.aborted) setOthers([]);
        return;
      }
      const rest: OtherCharacter[] = [];
      for (const [i, one] of library.data.characters.entries()) {
        if (rows.some((row) => row.show.id === one.id)) continue;
        const gallery = await client.call('character.gallery', { id: one.id }, { signal }).catch(() => undefined);
        const image = gallery?.kind === 'done' ? idleImage(gallery.data) : undefined;
        const name = textAt(library.untrusted, `characters[${i}].name`, one.name)?.text ?? one.id;
        rest.push({ id: one.id, name, adapter: one.adapter, ...(image === undefined ? {} : { image }) });
      }
      if (!signal.aborted) setOthers(rest);
    }
    load().catch(() => {
      if (!signal.aborted) setProblem(true);
    });
    return () => controller.abort();
  }, [client]);
  return { assistants, characters, others, brands, problem };
}

export function Characters() {
  const { id } = useParams<{ id?: string }>();
  return id ? <CharacterPage slug={id} /> : <Overview />;
}

function Overview() {
  const { assistants, characters, others, brands, problem } = useCharacters();
  const nameOf = useNameOf();
  const [choosing, setChoosing] = useState<{ assistant?: string; character?: string }>();

  return (
    <section className="stack">
      <header className="screen-head">
        <h1>Faces</h1>
        <p className="muted">
          Each assistant wears a face: how it looks on a meeting camera and how it sounds. Open a face to see its
          expressions and hear it.
        </p>
      </header>
      {problem && <p role="alert">Could not load the faces. Reload the page to try again.</p>}
      <section className="stack" aria-label="Assistants">
        <h2>Assistants</h2>
        {!assistants && !problem && <p role="status">Loading assistants…</p>}
        {assistants?.length === 0 && <p className="muted">No assistants yet.</p>}
        <div className="character-grid">
          {assistants?.map((a) => {
            const worn = a.character && characters?.find((c) => c.show.id === a.character);
            const other = a.character && !worn ? others?.find((one) => one.id === a.character) : undefined;
            return (
              <article className="character-card stack" key={a.slug} aria-label={`Assistant ${a.slug}`}>
                {worn && <Still slug={worn.slug} image={idleImage(worn.gallery)} />}
                {other && <Still slug={other.name} id={other.id} image={other.image} />}
                <h3>{a.name ? <UntrustedText inline {...a.name} label="Name" /> : a.slug}</h3>
                {a.meetingName && <UntrustedText inline {...a.meetingName} label="Meeting name" />}
                <p className="muted">
                  {a.roles.length === 0
                    ? 'Holds no role'
                    : `Roles: ${a.roles.map((r) => `${nameOf(r.role)}${r.default ? '' : ' (allowed)'}`).join(', ')}`}
                </p>
                {worn ? (
                  <Link href={`/characters/${encodeURIComponent(worn.slug)}`}>Face: {worn.slug}</Link>
                ) : a.character ? (
                  <p>Face: {other?.name ?? a.character}</p>
                ) : (
                  <p className="muted">Wears no face</p>
                )}
                {a.faces?.some((one) => one.face !== 'picture' && one.available) && <FacePicker wearers={[a]} bare />}
                <Link href={customizePath(a.slug)} className="btn btn-secondary">
                  Customize
                </Link>
                {characters && characters.length > 0 && (
                  <Button variant="secondary" onClick={() => setChoosing({ assistant: a.slug })}>
                    Change
                  </Button>
                )}
              </article>
            );
          })}
        </div>
      </section>
      <section className="stack" aria-label="Library">
        <h2>Library</h2>
        {!characters && !problem && <p role="status">Loading faces…</p>}
        {characters?.length === 0 && others?.length === 0 && (
          <EmptyState title="No faces yet">Link your Flayr account below to bring one in.</EmptyState>
        )}
        <div className="character-grid">
          {characters?.map((c) => {
            const wearers = (assistants ?? []).filter((a) => a.character !== null && a.character === c.show.id);
            return (
              <article className="character-card stack" key={c.slug} aria-label={`Face ${c.slug}`}>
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
                {c.show.id && assistants && assistants.length > 0 && (
                  <Button variant="secondary" onClick={() => setChoosing({ character: c.show.id ?? undefined })}>
                    Wear this
                  </Button>
                )}
                {c.show.id && sourceLabel(c.show.adapter) === 'Flayr' && (
                  <RefreshFromFlayr id={c.show.id} name={c.show.name ?? c.slug} />
                )}
              </article>
            );
          })}
          {others?.map((one) => {
            const wearers = (assistants ?? []).filter((a) => a.character === one.id);
            return (
              <article className="character-card stack" key={one.id} aria-label={`Face ${one.name}`}>
                <Still slug={one.name} id={one.id} image={one.image} />
                <h3>{one.name}</h3>
                <p className="muted">{sourceLabel(one.adapter)}</p>
                <p>
                  Worn by: {wearers.length === 0 ? 'nobody' : wearers.map((a) => a.name?.text ?? a.slug).join(', ')}
                </p>
                {sourceLabel(one.adapter) === 'Flayr' && <RefreshFromFlayr id={one.id} name={one.name} />}
              </article>
            );
          })}
        </div>
      </section>
      <FlayrAccount />
      {choosing && assistants && characters && (
        <GiveCharacter
          key={`${choosing.assistant ?? ''}/${choosing.character ?? ''}`}
          assistants={assistants}
          characters={characters}
          brands={brands}
          initial={choosing}
          onClose={() => setChoosing(undefined)}
        />
      )}
    </section>
  );
}

/** The name a character goes by, or the receptionist it was read through. */
function characterName(c: CharacterRow): string {
  return textAt(c.untrusted, 'name', c.show.name)?.text ?? c.slug;
}

/**
 * Gives an assistant a character: the assistant's meeting name and opening line with the character it wears now
 * and the chosen one side by side, then a request that waits for approval (PANT-3380).
 */
function GiveCharacter({
  assistants,
  characters,
  brands,
  initial,
  onClose,
}: {
  assistants: AssistantRow[];
  characters: CharacterRow[];
  brands: Record<string, string>;
  initial: { assistant?: string; character?: string };
  onClose(): void;
}) {
  const { client } = useServices();
  const [slug, setSlug] = useState(initial.assistant ?? assistants[0]?.slug);
  const assistant = assistants.find((a) => a.slug === slug);
  const [chosen, setChosen] = useState(
    initial.character ?? characters.find((c) => c.show.id && c.show.id !== assistant?.character)?.show.id ?? undefined,
  );
  const [line, setLine] = useState<unknown>();
  const [asked, setAsked] = useState<{ id: string; character: string }>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  // The opening line is the one of the receptionist the assistant answers for by default.
  const role = assistant && (assistant.roles.find((r) => r.default) ?? assistant.roles[0])?.role;
  useEffect(() => {
    setLine(undefined);
    if (!role) return;
    const controller = new AbortController();
    client
      .call('settings.show', { slug: role }, { signal: controller.signal })
      .then((shown) => {
        if (shown.kind === 'done' && !controller.signal.aborted)
          setLine(shown.data.settings.find((row) => row.setting === 'meetings.opening_line')?.value ?? 'default');
      })
      .catch(() => {});
    return () => controller.abort();
  }, [client, role]);

  const now = assistant?.character ? characters.find((c) => c.show.id === assistant.character) : undefined;
  const next = characters.find((c) => c.show.id === chosen);
  const name = assistant?.name?.text ?? assistant?.slug ?? '';
  const meetingName = assistant?.meetingName?.text ?? `${name} (AI assistant)`;
  const opening = role && line !== undefined ? openingLine(line, name, brands[role] ?? role) : undefined;

  async function ask() {
    if (!assistant?.stored || !next?.show.id) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await client.call('assistants.set', { ...assistant.stored, character: next.show.id });
      if (result.kind === 'pending_approval') setAsked({ id: result.approval.id, character: characterName(next) });
      else onClose();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not ask for the change. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const side = (title: string, c: CharacterRow | undefined, fallback: string) => (
    <article className="character-card stack" aria-label={title}>
      <h3>{title}</h3>
      {c && <Still slug={c.slug} image={idleImage(c.gallery)} />}
      <p>Face: {c ? characterName(c) : fallback}</p>
      <p>
        Meeting name: <UntrustedText inline text={meetingName} source="operator" label="Meeting name" />
      </p>
      <p>
        Opening line:{' '}
        {opening ? (
          <UntrustedText inline text={opening} source="operator" label="Opening line" />
        ) : role ? (
          'Loading…'
        ) : (
          'none, it holds no role and joins no meeting'
        )}
      </p>
    </article>
  );

  return (
    <section className="stack" aria-label="Give a face">
      <h2>Give a face</h2>
      <label>
        Assistant{' '}
        <select value={slug} disabled={busy || !!asked} onChange={(e) => setSlug(e.target.value)}>
          {assistants.map((a) => (
            <option key={a.slug} value={a.slug}>
              {a.name?.text ?? a.slug}
            </option>
          ))}
        </select>
      </label>
      <fieldset disabled={busy || !!asked}>
        <legend>Face</legend>
        {characters.flatMap((c) =>
          c.show.id
            ? [
                <label key={c.show.id}>
                  <input
                    type="radio"
                    name="character"
                    value={c.show.id}
                    checked={chosen === c.show.id}
                    onChange={() => setChosen(c.show.id ?? undefined)}
                  />{' '}
                  {characterName(c)}
                </label>,
              ]
            : [],
        )}
      </fieldset>
      <div className="character-grid">
        {side('Now', now, assistant?.character ?? 'none')}
        {side('New', next, 'none chosen')}
      </div>
      <p className="muted">
        The new face applies to calls and meetings that start after the change is approved. One in progress keeps the
        face it started with.
      </p>
      {problem && <p role="alert">{problem}</p>}
      {asked ? (
        <div className="stack">
          <p role="status">
            Waiting for approval: {name} keeps {now ? characterName(now) : 'no face'} until {asked.character} is
            approved.
          </p>
          <ApproveHere id={asked.id} label="character" onApproved={onClose} onRefused={onClose} />
          <p className="muted">It is also on the Approvals page.</p>
        </div>
      ) : !assistant?.stored ? (
        <>
          <p className="muted">
            This assistant's text is too long to send back from here, so no page gives it a face yet.
          </p>
          <AtATerminal command="cardea assistants set" />
        </>
      ) : (
        <div className="row">
          <Button disabled={busy || !next || next.show.id === assistant.character} onClick={() => void ask()}>
            {busy ? 'Asking…' : 'Ask for approval'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </div>
      )}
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
function Still({
  slug,
  id,
  image,
  alt = 'Idle',
}: {
  /** Whose image: a receptionist, or the name of the library character `id`. */
  slug: string;
  id?: string;
  image?: string;
  alt?: string;
}) {
  const { client } = useServices();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!image) return;
    const controller = new AbortController();
    client
      .characterImage(id === undefined ? slug : { id }, image, controller.signal)
      .then((preview) => {
        if (!controller.signal.aborted && /^data:image\/(?:png|jpeg|webp);base64,/.test(preview)) setSrc(preview);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [client, slug, id, image]);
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
  const nameOf = useNameOf();
  const name = show ? textAt(show.untrusted, 'name', show.data.name) : undefined;
  return (
    <section className="stack">
      <header className="screen-head">
        <Link href="/characters">All faces</Link>
        <h1>{name ? <UntrustedText inline {...name} label="Face" /> : `Face of ${nameOf(slug)}`}</h1>
        {show?.data.installed && (
          <p className="muted">
            {sourceLabel(show.data.adapter)} · {dateLabel(show.data.imported_at)}
          </p>
        )}
      </header>
      {problem && <p className="muted">Could not load all of this face's details.</p>}
      {gallery?.profile && gallery.profile.models.length > 0 && <MovingFace slug={slug} />}
      {gallery && gallery.states.length > 0 && <Expressions slug={slug} gallery={gallery} />}
      {wearers.some((a) => a.faces) && <FacePicker wearers={wearers.filter((a) => a.faces)} />}
      {show?.data.installed && <Details slug={slug} show={show.data} untrusted={show.untrusted} wearers={wearers} />}
      <CharacterEditor slug={slug} />
      <CharacterVoices key={slug} slug={slug} own={wearers.flatMap((a) => (a.voice ? [a.voice] : []))} />
    </section>
  );
}

const FACE_LABELS: Readonly<Record<Face, string>> = { picture: 'Still picture', '2d': '2D', '3d': '3D' };

/**
 * One choice per wearer: how its face is drawn on the Talk page and the meeting camera. It takes effect on the
 * next drawing, with no approval; a face the character has no files for cannot be picked, and says why.
 */
function FacePicker({
  wearers,
  bare = false,
}: {
  wearers: AssistantRow[] /** On a card: no heading. */;
  bare?: boolean;
}) {
  const { client } = useServices();
  const [chosen, setChosen] = useState<Record<string, { face: Face; faces: FaceOptions }>>({});
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  async function choose(assistant: string, face: Face) {
    setBusy(assistant);
    setProblem(undefined);
    try {
      const result = await client.call('assistants.face', { assistant, face });
      if (result.kind === 'done')
        setChosen((previous) => ({ ...previous, [assistant]: { face: result.data.face, faces: result.data.faces } }));
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not change the face. Try again.');
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <section className="stack" aria-label="Face">
      {!bare && (
        <>
          <h2>Face</h2>
          <p className="muted">
            How each assistant wearing this face is drawn on the Talk page and the meeting camera.
          </p>
        </>
      )}
      {wearers.map((a) => {
        const { face, faces = [] } = chosen[a.slug] ?? a;
        const name = a.name?.text ?? a.slug;
        return (
          <fieldset key={a.slug} className="stack" disabled={busy === a.slug}>
            <legend>{name}'s face</legend>
            {faces.map((option) => (
              <label key={option.face}>
                <input
                  type="radio"
                  name={`face-${a.slug}`}
                  value={option.face}
                  checked={face === option.face}
                  disabled={!option.available}
                  onChange={() => void choose(a.slug, option.face)}
                />{' '}
                {FACE_LABELS[option.face]}
                {!option.available && option.reason ? (
                  <span className="muted"> (unavailable: {option.reason})</span>
                ) : null}
              </label>
            ))}
          </fieldset>
        );
      })}
      {problem && <p role="alert">{problem}</p>}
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

/** Every text at `path[0]`, `path[1]` and on. An answer that marks outside text leaves the list itself empty. */
function textsAt(untrusted: Untrusted, path: string, values: readonly string[]): UntrustedValue[] {
  const texts: UntrustedValue[] = [];
  for (let i = 0; ; i++) {
    const text = textAt(untrusted, `${path}[${i}]`, values[i]);
    if (!text) return texts;
    texts.push(text);
  }
}

/** How the face behaves, as it came over with it (PANT-3656): to read, not to change here. */
function Manner({ manner, untrusted }: { manner: NonNullable<Show['manner']>; untrusted: Untrusted }) {
  const lists = [
    { title: 'Traits', label: 'Trait', texts: textsAt(untrusted, 'manner.traits', manner.traits) },
    {
      title: 'Catchphrases',
      label: 'Catchphrase',
      texts: textsAt(untrusted, 'manner.catchphrases', manner.catchphrases),
    },
  ].filter(({ texts }) => texts.length > 0);
  const humor = textAt(untrusted, 'manner.humor', manner.humor);
  const people = textAt(untrusted, 'manner.treats_people', manner.treats_people);
  const examples = manner.examples.flatMap((example, i) => {
    const said = textAt(untrusted, `manner.examples[${i}].said`, example.said);
    const answer = textAt(untrusted, `manner.examples[${i}].answer`, example.answer);
    return said && answer ? [{ at: `example-${i}`, said, answer }] : [];
  });
  return (
    <section className="stack" aria-label="Manner">
      <h3>Manner</h3>
      <p className="muted">
        What came with this face. An assistant wearing it talks this way in every reply. Where a tone you typed for the
        assistant says otherwise, your tone wins.
      </p>
      {humor && <UntrustedText {...humor} label="Humour" />}
      {people && <UntrustedText {...people} label="How it treats people" />}
      {lists.map(({ title, label, texts }) => (
        <div key={title}>
          <h4>{title}</h4>
          <ul>
            {[...new Map(texts.map((text) => [text.text, text])).values()].map((text) => (
              <li key={text.text}>
                <UntrustedText inline {...text} label={label} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      {examples.length > 0 && (
        <div>
          <h4>Examples</h4>
          <ul>
            {examples.map(({ at, said, answer }) => (
              <li className="stack" key={at}>
                <UntrustedText inline {...said} label="Somebody says" />
                <UntrustedText inline {...answer} label="It answers" />
              </li>
            ))}
          </ul>
        </div>
      )}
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
  const nameOf = useNameOf();
  const sheet = (field: 'tagline' | 'look' | 'pronouns') => textAt(untrusted, `sheet.${field}`, show.sheet?.[field]);
  const lines = (['tagline', 'look', 'pronouns'] as const).flatMap((field) => {
    const text = sheet(field);
    return text ? [{ field, text }] : [];
  });
  return (
    <section className="stack" aria-label="Personality and look">
      <h2>Personality</h2>
      {lines.length === 0 && !show.manner && wearers.every((a) => !a.tone && !a.bio) && (
        <p className="muted">No personality text.</p>
      )}
      {lines.map(({ field, text }) => (
        <UntrustedText key={field} {...text} label={`Face ${field}`} />
      ))}
      {wearers.map((a) => (
        <div className="stack" key={a.slug}>
          {a.tone && <UntrustedText {...a.tone} label={`${a.slug}'s tone`} />}
          {a.bio && <UntrustedText {...a.bio} label={`${a.slug}'s bio`} />}
        </div>
      ))}
      {show.manner && <Manner manner={show.manner} untrusted={untrusted} />}
      <h2>Background</h2>
      <p className="muted">{show.defaultBackground ?? 'None set'}</p>
      {show.models.length > 0 && (
        <>
          <h2>3D model</h2>
          <p className="muted">
            {show.models.map((m) => `${m.format.toUpperCase()} (${Math.ceil(m.bytes / 1024)} KB)`).join(', ')}. The live
            face is drawn on the meeting camera; {nameOf(slug)} has no still render of the model yet.
          </p>
        </>
      )}
      <h2>Licence and consent</h2>
      <Consent show={show} untrusted={untrusted} />
    </section>
  );
}
