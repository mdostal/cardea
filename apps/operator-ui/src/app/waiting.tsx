// What waits (PANT-3615): one meaning in the whole app. Pending approvals that have not expired and the selected
// receptionist's held booking requests, counted in one place. Home's menu entry, Home's "Waiting for you" and
// Conversations all read this hook, so they always say the same number. Deciding one updates it everywhere without a
// reload: an approval leaves `useApprovals().items` at once, and a booking sends `BOOKINGS_CHANGED`.
import { useContext } from 'react';
import { Link } from 'wouter';
import { useHeldRequests } from '../meetings/held';
import { type ApprovalItem, ApprovalsContext } from './approvals';
import { useRise } from './motion';
import { useSelection } from './services';

export interface Waiting {
  /** Approvals that wait, soonest expiry first. */
  approvals: readonly ApprovalItem[];
  /** Booking requests that wait for a yes. */
  bookings: ReturnType<typeof useHeldRequests>['held'];
  /** Everything that waits: approvals and booking requests. */
  count: number;
  /** Both parts in words, for a screen reader; empty when nothing waits. */
  label: string;
  /** True once both lists have answered. */
  loaded: boolean;
}

const NONE: readonly ApprovalItem[] = [];

/** One booking count in words. */
export function bookingsWords(count: number): string {
  return count === 1 ? '1 booking waits for your yes' : `${count} bookings wait for your yes`;
}

export function useWaiting(): Waiting {
  // A screen drawn on its own (outside the app's provider) counts no approvals rather than failing.
  const approvals = useContext(ApprovalsContext);
  const items = approvals?.items ?? NONE;
  const loaded = approvals?.loaded ?? true;
  const { slug } = useSelection();
  const held = useHeldRequests(slug);
  const parts = [
    items.length > 0 ? `${items.length} waiting for approval` : null,
    held.held.length > 0 ? bookingsWords(held.held.length) : null,
  ];
  return {
    approvals: items,
    bookings: held.held,
    count: items.length + held.held.length,
    label: parts.filter(Boolean).join(', '),
    loaded: loaded && (held.loaded || !slug),
  };
}

/** The count on Home in the menu; nothing when nothing waits. A screen reader hears both parts. */
export function WaitingBadge() {
  const { count, label, loaded } = useWaiting();
  // It pops once each time the count goes up (PANT-3618), never when it goes down or when the app opens.
  const rises = useRise(count, loaded);
  if (count === 0) return null;
  return (
    <span
      key={rises}
      className={rises ? 'badge nav-badge pop' : 'badge nav-badge'}
      data-testid="waiting-badge"
      title={label}
    >
      <span aria-hidden="true">{count}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

/** The same count as a line that leads to where it is decided; nothing when nothing waits. */
export function WaitingLink() {
  const { count, label } = useWaiting();
  if (count === 0) return null;
  return (
    <p className="small" data-testid="waiting-link">
      <Link href="/home" aria-label={`Waiting for you: ${label}`}>
        Waiting for you{' '}
        <span className="badge warn" aria-hidden="true">
          {count}
        </span>
      </Link>
    </p>
  );
}
