// Held booking requests (PANT-3416): a time the assistant offered and the person picked, waiting for the
// operator's yes. They show as a count on Meetings in the menu and first in the Inbox, so nobody misses one.
// Both read `booking.list` for the selected receptionist and follow each other through one window event.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookingRow, Untrusted } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { MAX_PAGE } from '../records/text';

/** Sent after a booking is approved, turned down or created anywhere in the app, so every count follows. */
export const BOOKINGS_CHANGED = 'cardea:bookings-changed';

export function bookingsChanged(): void {
  window.dispatchEvent(new Event(BOOKINGS_CHANGED));
}

/** How often the count is read again while the app is open; a push or focus reads it sooner. */
const REFRESH_MS = 60_000;

export interface HeldRequests {
  /** The requests waiting for a yes, with their index in `booking.list` for the `untrusted` paths. */
  held: ReadonlyArray<{ booking: BookingRow; at: string }>;
  untrusted: Untrusted;
  loaded: boolean;
  reload(): Promise<void>;
}

type Loaded = { bookings: readonly BookingRow[]; untrusted: Untrusted };
type Client = ReturnType<typeof useServices>['client'];

/** A read newer than this is reused when another holder mounts or the window regains focus. */
const FRESH_MS = 15_000;

/**
 * One read per receptionist, shared by every holder of the count: the menu mounts it in more than one place
 * (side menu, phone bar, More sheet) and swaps them as the window changes size, and each per-request read
 * spends the token's rate limit. A change made in the app (`BOOKINGS_CHANGED`, `reload`) always reads again.
 */
const reads = new WeakMap<Client, Map<string, { at: number; value?: Loaded; pending?: Promise<Loaded> }>>();

function read(client: Client, slug: string, force: boolean): Promise<Loaded> {
  let bySlug = reads.get(client);
  if (!bySlug) {
    bySlug = new Map();
    reads.set(client, bySlug);
  }
  const entry = bySlug.get(slug) ?? { at: 0 };
  bySlug.set(slug, entry);
  if (entry.pending) return entry.pending;
  if (!force && entry.value && Date.now() - entry.at < FRESH_MS) return Promise.resolve(entry.value);
  const pending = client
    .call('booking.list', { slug, limit: MAX_PAGE })
    .then(
      (result): Loaded =>
        result.kind === 'done'
          ? { bookings: result.data.bookings, untrusted: result.untrusted }
          : (entry.value ?? { bookings: [], untrusted: {} }),
      // No booking on this listener or no access: nothing is shown.
      (): Loaded => ({ bookings: [], untrusted: {} }),
    )
    .then((value) => {
      entry.value = value;
      entry.at = Date.now();
      return value;
    })
    .finally(() => {
      entry.pending = undefined;
    });
  entry.pending = pending;
  return pending;
}

function cached(client: Client, slug: string | null | undefined): Loaded | null {
  return (slug && reads.get(client)?.get(slug)?.value) || null;
}

/** The selected receptionist's requests that wait for the operator's yes; empty when unreadable. */
export function useHeldRequests(slug: string | null | undefined): HeldRequests {
  const { client } = useServices();
  const [state, setState] = useState<Loaded | null>(() => cached(client, slug));
  const latest = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      const mine = ++latest.current;
      if (!slug) return;
      const value = await read(client, slug, force);
      if (mine === latest.current) setState(value);
    },
    [client, slug],
  );
  const reload = useCallback(() => load(true), [load]);

  useEffect(() => {
    setState(cached(client, slug));
    void load(false);
    const again = () => void load(false);
    const changed = () => void load(true);
    const visible = () => {
      if (document.visibilityState !== 'hidden') again();
    };
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    window.addEventListener(BOOKINGS_CHANGED, changed);
    document.addEventListener('visibilitychange', visible);
    return () => {
      latest.current++;
      clearInterval(timer);
      window.removeEventListener('focus', again);
      window.removeEventListener(BOOKINGS_CHANGED, changed);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [client, slug, load]);

  const held = (state?.bookings ?? []).flatMap((booking, index) =>
    booking.state === 'requested' ? [{ booking, at: `bookings[${index}]` }] : [],
  );
  return { held, untrusted: state?.untrusted ?? {}, loaded: state !== null, reload };
}

/** The count on Meetings in the menu; nothing when no request waits. */
export function MeetingsBadge() {
  const { slug } = useSelection();
  const { held } = useHeldRequests(slug);
  if (held.length === 0) return null;
  const label = held.length === 1 ? '1 booking waits for your yes' : `${held.length} bookings wait for your yes`;
  return (
    <span className="badge nav-badge warn" data-testid="meetings-badge" title={label}>
      <span aria-hidden="true">{held.length}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
