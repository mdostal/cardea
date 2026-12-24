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

/** The selected receptionist's requests that wait for the operator's yes; empty when unreadable. */
export function useHeldRequests(slug: string | null | undefined): HeldRequests {
  const { client } = useServices();
  const [state, setState] = useState<{ bookings: readonly BookingRow[]; untrusted: Untrusted } | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    if (!slug) return;
    try {
      const result = await client.call('booking.list', { slug, limit: MAX_PAGE });
      if (mine !== latest.current || result.kind !== 'done') return;
      setState({ bookings: result.data.bookings, untrusted: result.untrusted });
    } catch {
      // No booking on this listener or no access: nothing is shown.
      if (mine === latest.current) setState({ bookings: [], untrusted: {} });
    }
  }, [client, slug]);

  useEffect(() => {
    setState(null);
    void reload();
    const again = () => void reload();
    const visible = () => {
      if (document.visibilityState !== 'hidden') again();
    };
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    window.addEventListener(BOOKINGS_CHANGED, again);
    document.addEventListener('visibilitychange', visible);
    return () => {
      latest.current++;
      clearInterval(timer);
      window.removeEventListener('focus', again);
      window.removeEventListener(BOOKINGS_CHANGED, again);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload]);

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
