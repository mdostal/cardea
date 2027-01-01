// One event stream for the whole tab, over every receptionist this sign-in may reach (PANT-3886; it was one for each,
// PANT-3650). Several screens listen at once (the alerts, the meetings, the inbox, the calls), some to everybody and
// some to one receptionist; the server allows few streams per sign-in, and a browser allows six connections to one
// address over all its tabs. So the screens of a tab share one, and each hears only whom it asked for.
//
// A tab nobody looks at holds no stream: when it is hidden the stream closes, and when it is shown again it opens
// where it stopped (`Last-Event-ID`), so its screens get what they missed. The one exception is the alerts: exactly
// one tab of the browser (the alerts keeper, chosen with a Web Lock, or a short lease in `localStorage` where the page
// has no Web Locks) keeps it open while hidden, so a call still rings somewhere.
//
// A screen that starts listening later first gets what the shared connection already brought for the conversations
// still going on, as a connection of its own would. A stream narrowed to one conversation is not shared.

import type { OpenStream } from '../app/services';
import type { EventStreamHandle, GoingOn, StreamEvent, StreamPosition } from './events';
import { browserStorage, ownName } from './place';

/** The most events of one receptionist kept for a screen that starts listening later. */
const KEEP = 2000;
/** The name the alerts keeper is chosen by, over every tab of this company at this address. */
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
        .request(ownName(ALERTS_KEEPER), { signal: abort.signal }, () => {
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
  const name = ownName(ALERTS_KEEPER);
  const changed = notifier();
  let keeper = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const read = (): { id: string; until: number } | null => {
    try {
      const value = JSON.parse(storage.getItem(name) ?? 'null');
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
      storage.setItem(name, JSON.stringify({ id, until: now() + leaseMs }));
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
      if (read()?.id === id) storage.removeItem(name);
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
    const { local } = browserStorage();
    if (local) return leaseKeeper(local);
  } catch {
    // No storage either: this tab keeps its alerts by itself.
  }
  return { want() {}, isKeeper: () => true, onChange() {} };
}

export function shareStreams(open: OpenStream, share: ShareOptions = {}): OpenStream {
  const visibility = share.visibility ?? documentVisibility();
  const keeper = share.keeper ?? browserKeeper();
  /** Screens that hold the stream; one still catching up is no listener yet. */
  let held = 0;
  /** Of those, the alerts screens. */
  let alerts = 0;
  const listeners = new Set<Options>();
  /** What each receptionist's conversations that go on said so far. */
  const kept = new Map<string, StreamEvent[]>();
  /** Where the connection stopped, for the next one. */
  let position: StreamPosition = { seqs: new Map() };
  /** Who the connection carries; null before it said so. */
  let carried: GoingOn | null = null;
  let handle: EventStreamHandle | undefined;

  const wanted = () => held > 0 && (!visibility.hidden() || (alerts > 0 && keeper.isKeeper()));
  const hears = (listener: Options, event: StreamEvent) =>
    listener.slug === undefined || listener.slug === event.receptionist;

  const start = () => {
    if (handle !== undefined) return;
    handle = open({
      position,
      onEvent(event) {
        const who = event.receptionist ?? '';
        const said = kept.get(who) ?? [];
        if (event.type === 'session.ended') {
          kept.set(
            who,
            said.filter((one) => one.sessionId !== event.sessionId),
          );
        } else if (event.sessionId !== '' && !said.some((one) => one.seq === event.seq)) {
          kept.set(who, [...said, event].slice(-KEEP));
        }
        for (const listener of [...listeners]) if (hears(listener, event)) listener.onEvent(event);
      },
      onLive(now) {
        carried = now;
        for (const [who, said] of kept)
          kept.set(
            who,
            said.filter((one) => now.get(who)?.has(one.sessionId)),
          );
        for (const listener of [...listeners]) listener.onLive?.(now);
      },
      onRestart() {
        kept.clear();
        for (const listener of [...listeners]) listener.onRestart?.();
      },
      onReset() {
        for (const listener of [...listeners]) listener.onReset?.();
      },
      onUnauthorized() {
        for (const listener of [...listeners]) listener.onUnauthorized?.();
      },
    });
  };

  const stop = () => {
    handle?.close();
    handle = undefined;
  };

  const settle = () => {
    if (wanted()) start();
    else stop();
  };
  visibility.onChange(settle);
  keeper.onChange(settle);

  return (options) => {
    if (options.session !== undefined || options.lastSeq !== undefined) return open(options);
    const { slug } = options;
    const keeps = options.keepsAlerts === true;
    held += 1;
    if (keeps) alerts += 1;
    let closed = false;
    const known = slug === undefined ? [...kept.values()].flat() : (kept.get(slug) ?? []);
    if (known.length === 0) listeners.add(options);
    else
      queueMicrotask(() => {
        if (closed) return;
        for (const [who, said] of kept)
          if (slug === undefined || slug === who) for (const event of said) options.onEvent(event);
        listeners.add(options);
      });
    keeper.want(alerts > 0);
    // One just made is not carried yet: the service looks again only every few seconds, a new connection at once.
    if (slug !== undefined && carried !== null && !carried.has(slug)) {
      carried = null;
      stop();
    }
    settle();
    return {
      close() {
        if (closed) return;
        closed = true;
        held -= 1;
        if (keeps) alerts -= 1;
        listeners.delete(options);
        // The next screen usually opens in the same moment the last one closes.
        queueMicrotask(() => {
          settle();
          keeper.want(alerts > 0);
          if (held > 0) return;
          // Nobody listens any more: the next screen starts with what goes on then.
          kept.clear();
          carried = null;
          position = { seqs: new Map() };
        });
      },
    };
  };
}
