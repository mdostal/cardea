// Pending approvals (D41), shared by the approvals screen, the navigation badge and the notice.
//
// The browser only READS approvals: it lists them with `approvals.list` and shows the terminal command
// that approves each one. Nothing here, or anywhere in the UI, can approve or reject; approval happens
// only at a terminal with `cardea approve <id>`.
//
// - The list is fetched on mount, every ten seconds while the page is visible, when the page becomes
//   visible again and on window focus.
// - Entries whose expiry has passed leave the list (a one-second clock runs while anything waits).
// - Every operation call goes through `withPendingNotices`: a 202 `pending_approval` answer becomes a
//   notice that links to the approvals screen, and the list is fetched again.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { OperationsClient, PendingApproval } from '../api/client';
import type { PendingApprovalEntry, UntrustedText } from '../api/operations';
import { type Services, ServicesProvider, useServices } from './services';

export const APPROVALS_PATH = '/approvals';
export const REFRESH_MS = 10_000;
const TICK_MS = 1_000;

export interface ApprovalItem extends PendingApprovalEntry {
  /** Expiry in milliseconds since the epoch. */
  expiresAt: number;
  /** Set when the API marked the described change as outside text. */
  untrustedSummary?: UntrustedText;
}

export interface ApprovalsState {
  /** Pending approvals that have not expired, soonest expiry first. */
  items: readonly ApprovalItem[];
  /** The current time used for countdowns. */
  now: number;
  /** True once a list answer has arrived. */
  loaded: boolean;
  failed: boolean;
  refresh(): void;
  notices: readonly PendingApproval[];
  dismiss(id: string): void;
}

const ApprovalsContext = createContext<ApprovalsState | null>(null);

export function useApprovals(): ApprovalsState {
  const state = useContext(ApprovalsContext);
  if (!state) throw new Error('useApprovals outside ApprovalsProvider');
  return state;
}

/** Wraps a client so any 202 `pending_approval` answer is also reported to `onPending`. */
export function withPendingNotices(
  client: OperationsClient,
  onPending: (approval: PendingApproval) => void,
): OperationsClient {
  return {
    characterImage: client.characterImage,
    recording: client.recording,
    liveCamera: client.liveCamera,
    liveRoom: client.liveRoom,
    liveVoice: client.liveVoice,
    async call(name, input, options) {
      const result = await client.call(name, input, options);
      if (result.kind === 'pending_approval') onPending(result.approval);
      return result;
    },
  } as OperationsClient;
}

/** Milliseconds since the epoch, or NaN when the value is not a time. */
export function expiryMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === 'string') return Date.parse(value);
  return Number.NaN;
}

function toItems(
  approvals: readonly PendingApprovalEntry[] | undefined,
  untrusted: Record<string, UntrustedText>,
): ApprovalItem[] {
  if (!Array.isArray(approvals)) return [];
  const items: ApprovalItem[] = [];
  approvals.forEach((entry, index) => {
    if (!entry || typeof entry.id !== 'string') return;
    const expiresAt = expiryMs(entry.expires_at);
    if (Number.isNaN(expiresAt)) return;
    const outside = untrusted[`approvals[${index}].summary`] ?? untrusted[`approvals.${index}.summary`];
    items.push({
      ...entry,
      summary: typeof entry.summary === 'string' ? entry.summary : '',
      expiresAt,
      ...(outside ? { untrustedSummary: outside } : {}),
    });
  });
  return items.sort((a, b) => a.expiresAt - b.expiresAt);
}

function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/**
 * Provides the approvals state and, to everything below it, services whose client reports 202
 * answers as notices. Place it inside the outer `ServicesProvider`.
 */
export function ApprovalsProvider({ children }: { children: ReactNode }) {
  const services = useServices();
  const raw = services.client;
  const [all, setAll] = useState<readonly ApprovalItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [notices, setNotices] = useState<readonly PendingApproval[]>([]);
  const live = useRef(true);
  const generation = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++generation.current;
    raw.call('approvals.list', {}).then(
      (result) => {
        if (!live.current || mine !== generation.current || result.kind !== 'done') return;
        setAll(toItems(result.data?.approvals, result.untrusted));
        setNow(Date.now());
        setLoaded(true);
        setFailed(false);
      },
      () => {
        if (!live.current || mine !== generation.current) return;
        setFailed(true);
      },
    );
  }, [raw]);

  useEffect(() => {
    live.current = true;
    refresh();
    const timer = setInterval(() => {
      if (pageVisible()) refresh();
    }, REFRESH_MS);
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (pageVisible()) refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live.current = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);

  // The countdown clock runs only while something waits.
  const waiting = all.length > 0;
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  const items = useMemo(() => all.filter((item) => item.expiresAt > now), [all, now]);

  const onPending = useCallback(
    (approval: PendingApproval) => {
      setNotices((current) => (current.some((n) => n.id === approval.id) ? current : [...current, approval]));
      refresh();
    },
    [refresh],
  );

  const dismiss = useCallback((id: string) => setNotices((current) => current.filter((n) => n.id !== id)), []);

  const wrapped = useMemo<Services>(
    () => ({ ...services, client: withPendingNotices(raw, onPending) }),
    [services, raw, onPending],
  );

  const state = useMemo<ApprovalsState>(
    () => ({ items, now, loaded, failed, refresh, notices, dismiss }),
    [items, now, loaded, failed, refresh, notices, dismiss],
  );

  return (
    <ApprovalsContext.Provider value={state}>
      <ServicesProvider services={wrapped}>{children}</ServicesProvider>
    </ApprovalsContext.Provider>
  );
}

/** The count on the navigation item; nothing when no approval waits. */
export function ApprovalsBadge() {
  const { items } = useApprovals();
  if (items.length === 0) return null;
  const label = `${items.length} waiting for approval`;
  return (
    <span className="badge nav-badge warn" data-testid="approvals-badge" title={label}>
      <span aria-hidden="true">{items.length}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
