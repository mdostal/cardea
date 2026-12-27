// One event stream per receptionist for the whole tab (PANT-3650). Several screens listen to the same receptionist at
// once (the alerts, the meetings, the inbox, the calls), the server allows few streams per sign-in, and a browser
// allows six connections to one address over all its tabs. So the screens of a tab share one.
//
// A tab nobody looks at holds no stream: when it is hidden its streams close, and when it is shown again they open
// where they stopped (`Last-Event-ID`), so its screens get what they missed. The one exception is the alerts: exactly
// one tab of the browser (the alerts keeper, chosen with a Web Lock, or a short lease in `localStorage` where the page
// has no Web Locks) keeps the receptionist its alerts watch open while hidden, so a call still rings somewhere.
//
// A screen that starts listening later first gets what the shared connection already brought for the conversations
// still going on, as a connection of its own would. A stream narrowed to one conversation is not shared.
import type { OpenStream } from '../app/services';
import type { EventStreamHandle, StreamEvent } from './events';

/** The most events kept for a screen that starts listening later. */
const KEEP = 2000;
/** The name the alerts keeper is chosen by, over every tab of this address. */
export const ALERTS_KEEPER = 'cardea:alerts-keeper';

type Options = Parameters<OpenStream>[0];

/** Whether the tab is seen. */
export interface TabVisibility {
  hidden(): boolean;
  onChange(listener: () => void): void;
}

/** Which one tab of the browser keeps the alerts while hidden. */
export interface AlertsKeeper {
  /** This tab has (or no longer has) an alerts screen, so it asks (or stops asking) to keep the alerts. */
  want(on: boolean): void;
  isKeeper(): boolean;
  onChange(listener: () => void): void;
}

export interface ShareOptions {
  visibility?: TabVisibility;
  keeper?: AlertsKeeper;
}

export function documentVisibility(doc: Document | undefined = globalThis.document): TabVisibility {
  return {
    hidden: () => doc?.visibilityState === 'hidden',
    onChange(listener) {
      doc?.addEventListener('visibilitychange', listener);
    },
  };
}

function notifier() {
  const listeners = new Set<() => void>();
  return {
    add: (listener: () => void) => void listeners.add(listener),
    fire: () => {
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The keeper is the tab holding the Web Lock; the lock passes to another asking tab when this one stops or closes. */
export function lockKeeper(locks: LockManager): AlertsKeeper {
  const changed = notifier();
  let keeper = false;
  let stop: (() => void) | null = null;
  return {
    want(on) {
      if (on === (stop !== null)) return;
      if (!on) {
        stop?.();
        stop = null;
        return;
      }
      const abort = new AbortController();
      let release = () => {};
      stop = () => {
        abort.abort();
        release();
      };
      locks
        .request(ALERTS_KEEPER, { signal: abort.signal }, () => {
          if (abort.signal.aborted) return;
          keeper = true;
          changed.fire();
          return new Promise<void>((resolve) => {
            release = () => {
              keeper = false;
              resolve();
              changed.fire();
            };
          });
        })
        .catch(() => {
          // Aborted before the lock came: this tab stopped asking.
        });
    },
    isKeeper: () => keeper,
    onChange: changed.add,
  };
}

/**
 * Where the page has no Web Locks (served over plain http to another device): a lease in `localStorage` that its
 * holder renews and that another asking tab takes once it runs out.
 */
export function leaseKeeper(
  storage: Storage,
  { id = Math.random().toString(36).slice(2), now = Date.now, renewMs = 2000, leaseMs = 5000 } = {},
): AlertsKeeper {
  const changed = notifier();
  let keeper = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const read = (): { id: string; until: number } | null => {
    try {
      const value = JSON.parse(storage.getItem(ALERTS_KEEPER) ?? 'null');
      return value && typeof value.id === 'string' && typeof value.until === 'number' ? value : null;
    } catch {
      return null;
    }
  };
  const set = (on: boolean) => {
    if (keeper === on) return;
    keeper = on;
    changed.fire();
  };
  const renew = () => {
    const held = read();
    if (held === null || held.id === id || held.until <= now()) {
      storage.setItem(ALERTS_KEEPER, JSON.stringify({ id, until: now() + leaseMs }));
    }
    set(read()?.id === id);
  };
  return {
    want(on) {
      if (on === (timer !== null)) return;
      if (on) {
        renew();
        timer = setInterval(renew, renewMs);
        return;
      }
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (read()?.id === id) storage.removeItem(ALERTS_KEEPER);
      set(false);
    },
    isKeeper: () => keeper,
    onChange: changed.add,
  };
}

export function browserKeeper(): AlertsKeeper {
  const locks = globalThis.navigator?.locks;
  if (locks) return lockKeeper(locks);
  try {
    if (globalThis.localStorage) return leaseKeeper(globalThis.localStorage);
  } catch {
    // No storage either: this tab keeps its alerts by itself.
  }
  return { want() {}, isKeeper: () => true, onChange() {} };
}

export function shareStreams(open: OpenStream, share: ShareOptions = {}): OpenStream {
  const visibility = share.visibility ?? documentVisibility();
  const keeper = share.keeper ?? browserKeeper();
  interface Shared {
    /** Screens that hold the stream; one still catching up is no listener yet. */
    held: number;
    /** Of those, the alerts screens. */
    alerts: number;
    listeners: Set<Options>;
    kept: StreamEvent[];
    lastSeq?: number;
    handle?: EventStreamHandle;
  }
  const bySlug = new Map<string, Shared>();

  const wanted = (shared: Shared) =>
    shared.held > 0 && (!visibility.hidden() || (shared.alerts > 0 && keeper.isKeeper()));

  const start = (slug: string, shared: Shared) => {
    if (shared.handle !== undefined) return;
    shared.handle = open({
      slug,
      // Opened again after the tab was hidden: on from where it stopped.
      ...(shared.lastSeq === undefined ? {} : { lastSeq: shared.lastSeq }),
      onEvent(event) {
        if (shared.lastSeq === undefined || event.seq > shared.lastSeq) shared.lastSeq = event.seq;
        if (event.type === 'session.ended') {
          shared.kept = shared.kept.filter((one) => one.sessionId !== event.sessionId);
        } else if (event.sessionId !== '' && !shared.kept.some((one) => one.seq === event.seq)) {
          shared.kept = [...shared.kept, event].slice(-KEEP);
        }
        for (const listener of [...shared.listeners]) listener.onEvent(event);
      },
      onReset() {
        shared.kept = [];
        for (const listener of [...shared.listeners]) listener.onReset?.();
      },
      onUnauthorized() {
        for (const listener of [...shared.listeners]) listener.onUnauthorized?.();
      },
    });
  };

  const stop = (shared: Shared) => {
    shared.handle?.close();
    shared.handle = undefined;
  };

  const settle = () => {
    for (const [slug, shared] of bySlug) {
      if (wanted(shared)) start(slug, shared);
      else stop(shared);
    }
  };
  visibility.onChange(settle);
  keeper.onChange(settle);

  const askKeeper = () => keeper.want([...bySlug.values()].some((shared) => shared.alerts > 0));

  return (options) => {
    if (options.session !== undefined || options.lastSeq !== undefined) return open(options);
    const { slug } = options;
    const alerts = options.keepsAlerts === true;
    const shared = bySlug.get(slug) ?? { held: 0, alerts: 0, listeners: new Set<Options>(), kept: [] };
    bySlug.set(slug, shared);
    shared.held += 1;
    if (alerts) shared.alerts += 1;
    let closed = false;
    if (shared.kept.length === 0) shared.listeners.add(options);
    else
      queueMicrotask(() => {
        if (closed) return;
        for (const event of shared.kept) options.onEvent(event);
        shared.listeners.add(options);
      });
    askKeeper();
    if (wanted(shared)) start(slug, shared);
    return {
      close() {
        if (closed) return;
        closed = true;
        shared.held -= 1;
        if (alerts) shared.alerts -= 1;
        shared.listeners.delete(options);
        // The next screen usually opens in the same moment the last one closes.
        queueMicrotask(() => {
          if (bySlug.get(slug) !== shared) return;
          if (shared.held === 0) {
            stop(shared);
            bySlug.delete(slug);
          } else if (!wanted(shared)) stop(shared);
          askKeeper();
        });
      },
    };
  };
}
