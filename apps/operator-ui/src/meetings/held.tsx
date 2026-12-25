// Held booking requests (PANT-3416): a time the assistant offered and the person picked, waiting for the
// operator's yes. They show as a count on Home in the menu, on Home and under Approvals, so nobody misses one.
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
  /** How many booked times are still ahead. */
  ahead: number;
  untrusted: Untrusted;
  loaded: boolean;
  reload(): Promise<void>;
}

type Read = { bookings: readonly BookingRow[]; untrusted: Untrusted };
type Client = ReturnType<typeof useServices>['client'];

/**
 * One read of `booking.list` per receptionist, shared by every holder (the menu's count, Home, Approvals, the
 * Inbox). The menu's count mounts again when the layout changes, and every holder listens for focus; reading once
 * for all of them keeps the app under the operator listener's rate limit.
 */
interface Shared {
  read: Read | null;
  at: number;
  pending: Promise<Read> | null;
}
const shared = new WeakMap<Client, Map<string, Shared>>();

function entry(client: Client, slug: string): Shared {
  const bySlug = shared.get(client) ?? new Map<string, Shared>();
  shared.set(client, bySlug);
  const found = bySlug.get(slug) ?? { read: null, at: 0, pending: null };
  bySlug.set(slug, found);
  return found;
}

/** The shared read, fresh within the refresh window unless `force`; one request in flight at a time. */
function readHeld(client: Client, slug: string, force: boolean): Promise<Read> {
  const it = entry(client, slug);
  if (it.pending) return it.pending;
  if (!force && it.read && Date.now() - it.at < REFRESH_MS) return Promise.resolve(it.read);
  const pending = (async (): Promise<Read> => {
    try {
      const result = await client.call('booking.list', { slug, limit: MAX_PAGE });
      if (result.kind !== 'done') return it.read ?? { bookings: [], untrusted: {} };
      return { bookings: result.data.bookings, untrusted: result.untrusted };
    } catch {
      // No booking on this listener or no access: nothing is shown.
      return { bookings: [], untrusted: {} };
    }
  })();
  it.pending = pending;
  void pending.then((read) => {
    it.read = read;
    it.at = Date.now();
    it.pending = null;
  });
  return pending;
}

/** The selected receptionist's requests that wait for the operator's yes; empty when unreadable. */
export function useHeldRequests(slug: string | null | undefined): HeldRequests {
  const { client } = useServices();
  const [state, setState] = useState<Read | null>(() => (slug ? entry(client, slug).read : null));
  const latest = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      const mine = ++latest.current;
      if (!slug) return;
      const read = await readHeld(client, slug, force);
      if (mine === latest.current) setState(read);
    },
    [client, slug],
  );
  const reload = useCallback(() => load(true), [load]);

  useEffect(() => {
    setState(slug ? entry(client, slug).read : null);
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
  const ahead = (state?.bookings ?? []).filter(
    (booking) => booking.state === 'booked' && Date.parse(booking.slot_start) > Date.now(),
  ).length;
  return { held, ahead, untrusted: state?.untrusted ?? {}, loaded: state !== null, reload };
}

/** The count on Home in the menu; nothing when no request waits. */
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
