// One part of the Customize page (PANT-3612). On a wide screen it stands open like any section; below 1100 px it is
// closed, its line says what is chosen now ("Voice: Kore"), and a link to it (`#voice`) opens it. Each part also
// tells the page whether it holds something that is not saved, so the save box never claims more than it knows.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '../app/media';
import type { CustomizePart } from './paths';

interface Folds {
  /** Every part stands open and has no line to press. */
  wide: boolean;
  opened: ReadonlySet<string>;
  setOpened(part: string, open: boolean): void;
  report(part: CustomizePart, unsaved: boolean): void;
}

/** A part shown by itself stands open. */
const FoldsContext = createContext<Folds>({ wide: true, opened: new Set(), setOpened: () => {}, report: () => {} });
export const FoldsProvider = FoldsContext.Provider;

const hashPart = () => window.location.hash.slice(1);

/** The page's side of it: which parts are open, and which hold something that is not saved. */
export function useFolds(): { folds: Folds; unsaved: ReadonlySet<CustomizePart> } {
  const wide = useMediaQuery('(min-width: 1100px)');
  const [opened, setAll] = useState<ReadonlySet<string>>(() => new Set([hashPart()]));
  const [unsaved, setUnsaved] = useState<ReadonlySet<CustomizePart>>(new Set());
  const setOpened = useCallback((part: string, open: boolean) => setAll((now) => withOne(now, part, open)), []);
  const report = useCallback((part: CustomizePart, open: boolean) => setUnsaved((now) => withOne(now, part, open)), []);
  useEffect(() => {
    const follow = () => setOpened(hashPart(), true);
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [setOpened]);
  const folds = useMemo(() => ({ wide, opened, setOpened, report }), [wide, opened, setOpened, report]);
  return { folds, unsaved };
}

function withOne<T>(now: ReadonlySet<T>, one: T, on: boolean): ReadonlySet<T> {
  if (now.has(one) === on) return now;
  const next = new Set(now);
  if (on) next.add(one);
  else next.delete(one);
  return next;
}

/** Tells the page that `part` holds something not saved, until it is saved or gone. */
export function useUnsaved(part: CustomizePart, unsaved: boolean): void {
  const { report } = useContext(FoldsContext);
  useEffect(() => {
    if (!unsaved) return;
    report(part, true);
    return () => report(part, false);
  }, [report, part, unsaved]);
}

export function Fold({
  part,
  title,
  now,
  children,
}: {
  part: CustomizePart;
  title: string;
  /** What is chosen now, for the line of a closed part. */
  now?: string | undefined;
  children: ReactNode;
}) {
  const { wide, opened, setOpened } = useContext(FoldsContext);
  return (
    <details
      id={part}
      className="custom-fold"
      open={wide || opened.has(part)}
      onToggle={(event) => {
        // A smaller "More" inside a part has a toggle of its own.
        if (!wide && event.target === event.currentTarget) setOpened(part, event.currentTarget.open);
      }}
    >
      <summary hidden={wide}>
        <h2>
          {title}
          {now ? (
            <>
              : <span>{now}</span>
            </>
          ) : null}
        </h2>
      </summary>
      {children}
    </details>
  );
}
