// The unread message count for the navigation badge. The shell asks `messages.list` for the selected
// receptionist's unread messages; the messages screen sets the count itself after it loads or marks
// one read, so the badge follows without another call. A token without `read_sensitive` gets no badge.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { useSelection, useServices } from './services';

export interface Unread {
  /** Unread messages on the selected receptionist; null when unknown or not readable. */
  count: number | null;
  set(count: number | null): void;
}

const UnreadContext = createContext<Unread>({ count: null, set: () => {} });

/** The most `messages.list` returns in one call. */
export const UNREAD_LIMIT = 500;

export function UnreadProvider({ children }: { children: ReactNode }) {
  const { client } = useServices();
  const { slug } = useSelection();
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    setCount(null);
    if (!slug) return;
    let live = true;
    client.call('messages.list', { slug, unread: true, limit: UNREAD_LIMIT }).then(
      (result) => {
        if (live && result.kind === 'done') setCount(result.data.messages.length);
      },
      () => {
        // No access or no answer: the badge stays hidden.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);

  const value = useMemo<Unread>(() => ({ count, set: setCount }), [count]);
  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
}

export function useUnread(): Unread {
  return useContext(UnreadContext);
}
