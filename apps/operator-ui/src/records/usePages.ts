// A list the service hands out page by page (s34, PANT-3817). `key` says what is asked for: another key reads from the
// first page again, while the rows of the old one stay until the new ones are there. Another `scope` drops them at
// once, so nobody's rows ever stand under somebody else's name.
import { useCallback, useEffect, useRef, useState } from 'react';

interface Read<P> {
  scope: string;
  key: string;
  pages: readonly P[];
}

export interface Pages<P> {
  /** Null until the first answer. */
  pages: readonly P[] | null;
  /** The rows shown are not yet the ones asked for. */
  busy: boolean;
  failed: boolean;
  /** Why it failed, for a refusal that is no fault. */
  error: unknown;
  retry(): void;
  /**
   * Reads the first page again without a word, for something new on top: the rows shown and the older pages stay. A row
   * may then be on two pages; the first one is the newer.
   */
  refresh(): void;
  /** Null when there is no older page. */
  more: (() => void) | null;
  /** The older page could not be read; `more` asks again. */
  moreFailed: boolean;
}

export function usePages<P extends { next: string | null }>(
  scope: string,
  key: string,
  read: (cursor: string | undefined) => Promise<P>,
): Pages<P> {
  const [done, setDone] = useState<Read<P> | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  const [round, setRound] = useState(0);
  const latest = useRef(read);
  latest.current = read;
  const wanted = useRef('');
  const latestScope = useRef(scope);
  latestScope.current = scope;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read the list again.
  useEffect(() => {
    let live = true;
    wanted.current = key;
    setFailed(null);
    setMoreFailed(false);
    latest.current(undefined).then(
      (page) => live && setDone({ scope, key, pages: [page] }),
      (error: unknown) => live && setFailed({ key, error }),
    );
    return () => {
      live = false;
    };
  }, [scope, key, round]);

  const refresh = useCallback(() => {
    const from = latest.current;
    from(undefined).then(
      (page) =>
        wanted.current === key &&
        setDone((old) =>
          old?.key === key && old.scope === scope && latestScope.current === scope
            ? { ...old, pages: old.pages.length === 1 ? [page] : [page, ...old.pages] }
            : old,
        ),
      () => undefined,
    );
  }, [key, scope]);

  const loading = useRef(false);
  const own = done?.scope === scope ? done : null;
  const next = own?.key === key ? own.pages.at(-1)?.next : null;
  const more = useCallback(() => {
    if (!next || loading.current) return;
    loading.current = true;
    setMoreFailed(false);
    latest
      .current(next)
      .then(
        (page) =>
          wanted.current === key &&
          setDone((old) => (old?.key === key ? { ...old, pages: [...old.pages, page] } : old)),
        () => wanted.current === key && setMoreFailed(true),
      )
      .finally(() => {
        loading.current = false;
      });
  }, [next, key]);

  return {
    pages: own?.pages ?? null,
    busy: own?.key !== key && failed?.key !== key,
    failed: failed?.key === key,
    error: failed?.error,
    retry: () => setRound((n) => n + 1),
    refresh,
    more: next ? more : null,
    moreFailed,
  };
}
