// Pending approvals (D41), shared by the approvals screen, the navigation badge and the notice.
//
// This part only READS approvals, with `approvals.list`. A signed-in person decides one in `ApproveHere`, through
// the browser session's own route (`api/person.ts`, D110); no operation approves.
//
// - The list is fetched on mount, every ten seconds while the page is visible, when the page becomes
//   visible again and on window focus.
// - Entries whose expiry has passed leave the list (a one-second clock runs while anything waits).
// - Every operation call goes through `withPendingNotices`: a 202 `pending_approval` answer becomes a
//   notice that links to the approvals screen, and the list is fetched again.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { OperationsClient, PendingApproval } from '../api/client';
import type { PendingApprovalEntry, UntrustedText } from '../api/operations';
import { wantsMotion } from './motion';
import { type Services, ServicesProvider, useServices } from './services';

export const APPROVALS_PATH = '/approvals';
export const REFRESH_MS = 10_000;
const TICK_MS = 1_000;
/** How long a decided row stays, so "Approved" is read before it goes. */
export const DECIDED_MS = 4_000;
/**
 * How long a decided row takes to close up (PANT-3618), so the rows below move up and are not simply there. It starts
 * only once the pointer is still, and the list takes no press while it runs. With less motion asked it is 0.
 */
export const CLOSE_MS = 240;
/** A list that is read again waits this long after the pointer last moved or was pressed, so no button moves under it. */
const STILL_MS = 400;
/** It never waits longer than this. */
const HOLD_MS = 3_000;

export interface ApprovalItem extends PendingApprovalEntry {
  /** Expiry in milliseconds since the epoch. */
  expiresAt: number;
  /** Set when the API marked the described change as outside text. */
  untrustedSummary?: UntrustedText;
}

export interface ApprovalsState {
  /** Pending approvals that have not expired, soonest expiry first. */
  items: readonly ApprovalItem[];
  /** The rows to draw: `items`, and for a few seconds one that was just decided, so its answer can be read. */
  rows: readonly ApprovalItem[];
  /** Keeps the row of a change that was just decided for `DECIDED_MS`. */
  decided(id: string): void;
  /** The decided rows that are closing up now; the list draws them as leaving and takes no press meanwhile. */
  leaving: ReadonlySet<string>;
  /** The current time used for countdowns. */
  now: number;
  /** True once a list answer has arrived. */
  loaded: boolean;
  failed: boolean;
  refresh(): void;
  notices: readonly PendingApproval[];
  dismiss(id: string): void;
}

export const ApprovalsContext = createContext<ApprovalsState | null>(null);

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
    characterModel: client.characterModel,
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

/** Runs `apply` when the pointer has been still for a moment, so a list never moves under a finger. */
function whenStill(last: { current: number }, apply: () => void) {
  const since = Date.now();
  const check = () => {
    const now = Date.now();
    if (now - last.current >= STILL_MS || now - since >= HOLD_MS) apply();
    else setTimeout(check, STILL_MS);
  };
  check();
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
  const [kept, setKept] = useState<readonly ApprovalItem[]>([]);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const live = useRef(true);
  const generation = useRef(0);
  const pointed = useRef(0);
  const current = useRef(all);
  current.current = all;

  useEffect(() => {
    const point = () => {
      pointed.current = Date.now();
    };
    window.addEventListener('pointermove', point, { passive: true });
    window.addEventListener('pointerdown', point, { passive: true });
    return () => {
      window.removeEventListener('pointermove', point);
      window.removeEventListener('pointerdown', point);
    };
  }, []);

  const decided = useCallback((id: string) => {
    const item = current.current.find((one) => one.id === id);
    if (!item) return;
    setKept((now) => (now.some((one) => one.id === id) ? now : [...now, item]));
    setAll((now) => now.filter((one) => one.id !== id));
    const drop = () => {
      if (!live.current) return;
      setKept((now) => now.filter((one) => one.id !== id));
      setLeaving((now) => {
        if (!now.has(id)) return now;
        const next = new Set(now);
        next.delete(id);
        return next;
      });
    };
    // The row goes once the pointer is still, so the rows below never move under a finger that is about to press.
    const close = () => {
      if (!live.current) return;
      if (!wantsMotion()) {
        drop();
        return;
      }
      setLeaving((now) => new Set(now).add(id));
      setTimeout(drop, CLOSE_MS);
    };
    setTimeout(() => whenStill(pointed, close), DECIDED_MS);
  }, []);

  const refresh = useCallback(() => {
    const mine = ++generation.current;
    raw.call('approvals.list', {}).then(
      (result) => {
        if (!live.current || mine !== generation.current || result.kind !== 'done') return;
        const next = toItems(result.data?.approvals, result.untrusted);
        setLoaded(true);
        setFailed(false);
        // The same list only sets the clock; one that changed waits until the pointer is still.
        const apply = () => {
          if (!live.current || mine !== generation.current) return;
          setAll(next);
          setNow(Date.now());
        };
        if (current.current.length === 0) apply();
        else whenStill(pointed, apply);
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
  const rows = useMemo(
    () =>
      kept.length === 0
        ? items
        : [...items.filter((item) => !kept.some((one) => one.id === item.id)), ...kept].sort(
            (a, b) => a.expiresAt - b.expiresAt,
          ),
    [items, kept],
  );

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
    () => ({ items, rows, decided, leaving, now, loaded, failed, refresh, notices, dismiss }),
    [items, rows, decided, leaving, now, loaded, failed, refresh, notices, dismiss],
  );

  return (
    <ApprovalsContext.Provider value={state}>
      <ServicesProvider services={wrapped}>{children}</ServicesProvider>
    </ApprovalsContext.Provider>
  );
}
