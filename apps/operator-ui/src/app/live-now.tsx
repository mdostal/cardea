// What goes on now with every receptionist this sign-in may see (PANT-3886), from the one event stream of the tab: the
// alerts, the live rows on Conversations and the ring on a face all read it here. It holds the last thing said, not
// the conversation; the live panel has that. A conversation that ended stays for a moment, marked as over, so its row
// can wait for the finished one: the service writes that a little after the end.
//
// Names and words of a conversation are outside text: they stay `UntrustedText` values and are drawn only by it.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { GoingOn, StreamEvent } from '../api/events';
import type { UntrustedText } from '../api/operations';
import { SETUP_HELPER } from '../setup/setup-helper';
import { useServices } from './services';

export interface LiveConversation {
  id: string;
  receptionist: string;
  /** Epoch milliseconds; null when its start was not seen. */
  startedAt: number | null;
  caller?: UntrustedText;
  listedAs?: UntrustedText;
  channel?: { id: string; kind: string };
  /** The last thing the other side said. */
  said?: UntrustedText;
  /** An operator holds the conversation. */
  taken: boolean;
  /** The caller asked for the operator and waits. */
  waiting: boolean;
  /** Set once it ended, epoch milliseconds. */
  endedAt?: number;
}

/** How long one that ended is still told of, for the list to get its finished row. */
export const LINGER_MS = 20_000;

export interface LiveNow {
  /** Oldest first, with those that ended a moment ago. */
  conversations: readonly LiveConversation[];
  /** The receptionists in a conversation now. */
  busy: ReadonlySet<string>;
  /** Goes up each time the stream was made again: a list read before may lack something. */
  rejoined: number;
  /** Everything the stream brings, for the alerts; returns the way to stop. */
  listen(listener: LiveListener): () => void;
}

export interface LiveListener {
  onEvent(event: StreamEvent): void;
  /** What still goes on after the connection was made again; anything else is over. */
  onLive(now: GoingOn): void;
  onRestart(): void;
}

const NOTHING: LiveNow = { conversations: [], busy: new Set(), rejoined: 0, listen: () => () => {} };
const LiveNowContext = createContext<LiveNow>(NOTHING);

/** Outside the provider (a screen drawn on its own) nothing goes on. */
export const useLiveNow = (): LiveNow => useContext(LiveNowContext);

const keyOf = (receptionist: string, id: string) => `${receptionist} ${id}`;

type Held = ReadonlyMap<string, LiveConversation>;

/** One event on what is held; the same map when it changes nothing here. */
export function observe(held: Held, event: StreamEvent, now: number): Held {
  const { receptionist, sessionId: id, type, data } = event;
  if (!receptionist || receptionist === SETUP_HELPER || !id) return held;
  const key = keyOf(receptionist, id);
  const old = held.get(key);
  if (old?.endedAt !== undefined) return held;
  const put = (change: Partial<LiveConversation>): Held =>
    new Map(held).set(key, {
      ...(old ?? { id, receptionist, startedAt: null, taken: false, waiting: false }),
      ...(event.channel ? { channel: event.channel } : {}),
      ...change,
    });
  const text = (field: string) => {
    const value = event.untrusted?.[field];
    return typeof value?.text === 'string' ? value : undefined;
  };
  switch (type) {
    case 'session.started': {
      const at = Date.parse(event.at);
      const caller = text('caller');
      const listedAs = text('listedAs');
      return put({
        startedAt: Number.isNaN(at) ? null : at,
        ...(caller ? { caller } : {}),
        ...(listedAs ? { listedAs } : {}),
      });
    }
    case 'turn.heard': {
      const said = text('text');
      return said ? put({ said }) : old ? held : put({});
    }
    case 'takeover.state':
      return put({ taken: data.mode === 'operator', ...(data.mode === 'operator' ? { waiting: false } : {}) });
    case 'handover.state':
      return put({ waiting: data.state === 'waiting' });
    case 'session.ended':
      // One whose start was never seen here is only in the list.
      return old ? put({ endedAt: now, waiting: false }) : held;
    default:
      return held;
  }
}

export function LiveNowProvider({ children }: { children: ReactNode }) {
  const { openStream } = useServices();
  const [held, setHeld] = useState<Held>(new Map());
  const [rejoined, setRejoined] = useState(0);
  const joined = useRef(false);
  const listeners = useRef(new Set<LiveListener>());
  const listen = useCallback((listener: LiveListener) => {
    listeners.current.add(listener);
    return () => void listeners.current.delete(listener);
  }, []);

  useEffect(() => {
    const tell = (say: (listener: LiveListener) => void) => {
      for (const listener of [...listeners.current]) say(listener);
    };
    const handle = openStream({
      keepsAlerts: true,
      onEvent(event) {
        setHeld((old) => observe(old, event, Date.now()));
        tell((listener) => listener.onEvent(event));
      },
      onLive(now) {
        setHeld((old) => {
          const left = [...old].filter(
            ([, one]) => one.endedAt !== undefined || now.get(one.receptionist)?.has(one.id) === true,
          );
          return left.length === old.size ? old : new Map(left);
        });
        if (joined.current) setRejoined((n) => n + 1);
        joined.current = true;
        tell((listener) => listener.onLive(now));
      },
      onRestart() {
        setHeld(new Map());
        tell((listener) => listener.onRestart());
      },
    });
    return () => {
      handle.close();
      setHeld(new Map());
    };
  }, [openStream]);

  // The one that ended first is put away when its time is up; then this looks again.
  useEffect(() => {
    const ends = [...held.values()].flatMap((one) => (one.endedAt === undefined ? [] : [one.endedAt]));
    if (ends.length === 0) return;
    const timer = setTimeout(
      () =>
        setHeld(
          (old) =>
            new Map([...old].filter(([, one]) => one.endedAt === undefined || Date.now() - one.endedAt < LINGER_MS)),
        ),
      Math.max(0, Math.min(...ends) + LINGER_MS - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [held]);

  const value = useMemo<LiveNow>(() => {
    const conversations = [...held.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    return {
      conversations,
      busy: new Set(conversations.filter((one) => one.endedAt === undefined).map((one) => one.receptionist)),
      rejoined,
      listen,
    };
  }, [held, rejoined, listen]);
  return <LiveNowContext.Provider value={value}>{children}</LiveNowContext.Provider>;
}
