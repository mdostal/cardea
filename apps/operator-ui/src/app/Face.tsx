// The face of a receptionist, small (PANT-3817): the still picture of the assistant that answers, or its initials in a
// colour of its own when it has none, or until the picture is there. It is decoration: the name always stands beside it.
import { useEffect, useState } from 'react';
import type { OperationsClient } from '../api/client';
import { useLiveNow } from './live-now';
import { type Receptionist, useReceptionists } from './receptionists';
import { twoLines } from './scope';
import { useServices } from './services';

/** Each picture is read once per sign-in; the same assistant in two jobs is one picture. */
const pictures = new WeakMap<OperationsClient, Map<string, Promise<string | null>>>();

function pictureOf(client: OperationsClient, slug: string, id: string): Promise<string | null> {
  const read = pictures.get(client) ?? new Map<string, Promise<string | null>>();
  pictures.set(client, read);
  const known = read.get(id);
  if (known) return known;
  const { signal } = new AbortController();
  const asked = (async () => {
    const gallery = await client.call('character.gallery', { slug, answering: true });
    if (gallery.kind !== 'done') return null;
    const { states } = gallery.data;
    const image = (states.find((row) => row.state === 'idle') ?? states[0])?.image;
    return image ? client.characterImage({ slug, answering: true }, image, signal) : null;
  })().catch(() => {
    // Asked again the next time a page draws it.
    read.delete(id);
    return null;
  });
  read.set(id, asked);
  return asked;
}

export function initialsOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => [...word][0]?.toUpperCase() ?? '');
  return letters.join('') || '?';
}

/** How many colours `styles/base.css` has for a face without a picture. */
const TONES = 6;
export function toneOf(id: string): number {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0;
  return sum % TONES;
}

/** `live` draws the ring of one in a conversation now; the words for it stand beside the face. */
export function Face({ one, small = false, live = false }: { one: Receptionist; small?: boolean; live?: boolean }) {
  const { client } = useServices();
  const [picture, setPicture] = useState<string | null>(null);
  const { slug, assistant } = one;
  const id = assistant?.id ?? slug;
  const has = assistant?.picture === true;
  useEffect(() => {
    let here = true;
    setPicture(null);
    if (has) void pictureOf(client, slug, id).then((src) => here && setPicture(src));
    return () => {
      here = false;
    };
  }, [client, slug, id, has]);
  return (
    <span
      className={small ? 'face small-face' : 'face'}
      data-tone={toneOf(id)}
      data-live={live || undefined}
      aria-hidden="true"
    >
      {picture ? <img src={picture} alt="" /> : initialsOf(twoLines(one).name)}
    </span>
  );
}

/** Up to three faces, one over the other, for a group or everyone; those in a conversation now come first. */
export function Faces({ of }: { of: readonly Receptionist[] }) {
  const { busy } = useLiveNow();
  const first = [...of].sort((a, b) => Number(busy.has(b.slug)) - Number(busy.has(a.slug)));
  return (
    <span className="faces" aria-hidden="true">
      {first.slice(0, 3).map((one) => (
        <Face key={one.slug} one={one} small live={busy.has(one.slug)} />
      ))}
    </span>
  );
}

/** After a name in what a screen reader hears: that this one is in a conversation now. */
export const LIVE_WORDS = ', in a conversation now';

/** "live", or "2 live" for several, beside a name; nothing while nobody is in a conversation. */
export function LiveWord({ of, count = false }: { of: readonly Receptionist[]; count?: boolean }) {
  const { busy } = useLiveNow();
  const n = of.filter((one) => busy.has(one.slug)).length;
  return n === 0 ? null : (
    <>
      {' '}
      <span className="live-word">{count ? `${n} live` : 'live'}</span>
    </>
  );
}

/** Who handled a row: the face and the name; with the job too when another receptionist goes by the same name. */
export function HandledBy({ slug }: { slug: string }) {
  const { list, nameOf } = useReceptionists();
  const one = list?.find((receptionist) => receptionist.slug === slug);
  const { name, job } = one ? twoLines(one) : { name: nameOf(slug), job: '' };
  const alike = list?.some((other) => other.slug !== slug && twoLines(other).name === name) === true;
  return (
    <span className="handled-by">
      {one ? <Face one={one} small /> : null}
      <span>
        <span className="sr-only">Handled by </span>
        {name}
        {alike && job ? <span className="small muted">, {job}</span> : null}
      </span>
    </span>
  );
}
