// The companies behind one address (s51-swap, PANT-4910). The list is the address's own; nothing of another company is
// in it but its name and whether it runs. Changing to one is a new page load in the same window, so nothing of the
// first is left in the second, and the browser's Back returns to the first.
//
// A company that does not run is said on its own page, and the page goes on by itself once it is back. The app is then
// drawn anew, unless a talk or half-written words are in it.
import {
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { matchRoute, useRouter } from 'wouter';
import type { Away, Company, Door } from '../api/door';
import { companyTag, pageBase, shared } from '../api/place';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { type Held, held, watchWriting } from './holding';
import { HOME, routes } from './routes';
import { Tile } from './Tile';

/** The company used last in this browser; the address without a company opens it. */
export const LAST_KEY = 'cardea.door.last';
/** How often an address with a company that is away is asked again. */
export const STARTING_POLL_MS = 2_000;
export const DOWN_POLL_MS = 5_000;

export interface Companies {
  /** Every company of this address, once it is known. */
  list: readonly Company[];
  here: Company | null;
  /** More than one: only then is there anything to change. */
  several: boolean;
  check(): Promise<void>;
  /** Loads the same part of the app in another company; with `instead`, Back does not come to this page again. */
  open(tag: string, instead?: boolean): void;
}

const CompaniesContext = createContext<Companies | null>(null);

/** The companies of this address; null on an install's own page. */
export const useCompanies = (): Companies | null => useContext(CompaniesContext);

type Matcher = (pattern: string, path: string) => boolean;

/** The part of the app `path` is in, without the record that is open: that belongs to one company. */
export function samePart(path: string, matches: Matcher): string {
  if (path === '/devices' || path === '/install') return path;
  const screen = routes.find((one) => matches(one.pattern ?? one.path, path));
  if (!screen) return HOME;
  // Every company has the same settings pages.
  return screen.path === '/settings' ? path : screen.path;
}

function lastUsed(): string | null {
  try {
    return shared.get(LAST_KEY);
  } catch {
    return null;
  }
}

function remember(tag: string) {
  try {
    shared.set(LAST_KEY, tag);
  } catch {
    // Without storage the first company opens.
  }
}

export interface CompaniesProviderProps {
  door: Door;
  /** Goes to an address in this window; tests pass a fake. */
  leave?: ((url: string) => void) | undefined;
  children: ReactNode;
}

export function CompaniesProvider({ door, leave, children }: CompaniesProviderProps) {
  const tag = companyTag();
  const { parser } = useRouter();
  const [list, setList] = useState<readonly Company[] | null>(null);
  /** What the company's own calls were answered with, until the list says it runs. */
  const [heard, setHeard] = useState<Away | null>(null);
  const [failed, setFailed] = useState(false);
  const heardAt = useRef(0);
  const asked = useRef(0);

  const check = useCallback(async () => {
    asked.current += 1;
    const mine = asked.current;
    const since = heardAt.current;
    try {
      const now = await door.companies();
      if (mine !== asked.current) return;
      setList(now);
      setFailed(false);
      // Said after this question was asked: the next answer decides.
      if (since === heardAt.current) setHeard((old) => (old === 'down' ? null : old));
    } catch {
      if (mine === asked.current) setFailed(true);
    }
  }, [door]);

  useEffect(() => void check(), [check]);
  useEffect(
    () =>
      door.onAway((why) => {
        heardAt.current += 1;
        setHeard(why);
      }),
    [door],
  );
  useEffect(() => watchWriting(), []);

  const here = list?.find((one) => one.tag === tag) ?? null;
  const why: Away | 'starting' | null =
    tag === null || list === null
      ? null
      : here === null
        ? 'unknown'
        : heard === 'removed' || heard === 'unknown'
          ? heard
          : here.state !== 'up'
            ? here.state
            : // Its calls fail and the list does not know yet: it is just stopping, or just coming back.
              heard === null
              ? null
              : 'starting';

  const waits =
    failed || why === 'down' || why === 'starting' || (tag === null && list?.every((c) => c.state !== 'up'));
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => void check(), why === 'down' ? DOWN_POLL_MS : STARTING_POLL_MS);
    return () => clearInterval(timer);
  }, [waits, why, check]);

  // Also when the browser brings this page back with Back, without loading it.
  const known = here !== null;
  useEffect(() => {
    if (tag === null || !known) return;
    remember(tag);
    const back = () => remember(tag);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, [tag, known]);

  const open = useCallback(
    (to: string, instead = false) => {
      const path = window.location.pathname.slice(pageBase().length) || '/';
      const url = `/ui/c/${to}${samePart(path, (pattern, at) => matchRoute(parser, pattern, at)[0])}`;
      if (leave) leave(url);
      else if (instead) window.location.replace(url);
      else window.location.assign(url);
    },
    [leave, parser],
  );

  // Drawn anew when it is back, so no page is left with what failed meanwhile; kept while something is in it.
  const [drawn, setDrawn] = useState(0);
  const wasAway = useRef(false);
  /** The app was never drawn while the company was away from the start: it would only show what failed. */
  const [begun, setBegun] = useState(false);
  useEffect(() => {
    if (why !== null) wasAway.current = true;
    else if (list !== null) {
      setBegun(true);
      if (wasAway.current && held() === null) setDrawn((n) => n + 1);
      wasAway.current = false;
    }
  }, [why, list]);

  const value = useMemo<Companies>(
    () => ({ list: list ?? [], here, several: (list?.length ?? 0) > 1, check, open }),
    [list, here, check, open],
  );
  const away = why === null || list === null ? null : <CompanyAway why={why} over={begun} />;
  return (
    <CompaniesContext.Provider value={value}>
      {tag === null ? (
        <Beginning known={list !== null} />
      ) : away !== null && !begun ? null : (
        <Fragment key={drawn}>{children}</Fragment>
      )}
      {away}
    </CompaniesContext.Provider>
  );
}

/** The address without a company: goes on to the one used last, else to the first that runs. */
function Beginning({ known }: { known: boolean }) {
  const companies = useCompanies();
  const { list = [], open } = companies ?? {};
  const last = lastUsed();
  const to = list.find((one) => one.tag === last) ?? list.find((one) => one.state === 'up') ?? list[0];
  const went = useRef(false);
  useEffect(() => {
    if (!to || went.current) return;
    went.current = true;
    open?.(to.tag, true);
  }, [to, open]);
  return (
    <main className="shell-main sign-in">
      <section aria-labelledby="screen-title" className="card">
        <p className="brand">
          <Mark />
          Cardea
        </p>
        <h1 id="screen-title">{known && !to ? 'No company yet' : 'Opening Cardea'}</h1>
        {known && !to ? (
          <p>No company was added to this address. Add one on the computer Cardea runs on.</p>
        ) : (
          <StatusLine tone="info">One moment.</StatusLine>
        )}
      </section>
    </main>
  );
}

const STATE_WORDS: Readonly<Record<Company['state'], string>> = {
  up: '',
  starting: 'Starting again',
  down: 'Not running',
};

const ASK: Readonly<Record<Held, (to: string) => string>> = {
  talk: (to) => `A conversation is open here. Changing to ${to} ends your part in it.`,
  words: (to) => `Something you wrote here is not sent or saved yet. Changing to ${to} loses it.`,
};

/** One row for each company: a press changes to it, after one question when something would be lost. */
export function CompanyRows({ of, onHere }: { of: readonly Company[]; onHere?: () => void }) {
  const companies = useCompanies();
  const [asking, setAsking] = useState<{ tag: string; what: Held } | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    if (asking) stay.current?.focus();
    else row.current?.focus();
    if (!asking) row.current = null;
  }, [asking]);
  if (!companies) return null;
  const { here, open } = companies;
  return (
    <ul className="company-rows">
      {of.map(({ tag, name, state }) => (
        <li key={tag}>
          <a
            className="who-pick company-pick"
            href={`/ui/c/${tag}/`}
            aria-current={tag === here?.tag ? 'true' : undefined}
            data-company={tag}
            data-state={state}
            onClick={(event) => {
              // A new tab or window takes nothing away here.
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              if (tag === here?.tag) return onHere?.();
              const what = held();
              if (what === null) return open(tag);
              row.current = event.currentTarget;
              setAsking({ tag, what });
            }}
          >
            <Tile name={name} />
            <span className="who-words">
              {name}
              {tag === here?.tag ? (
                <small>Open now</small>
              ) : state === 'up' ? null : (
                <small>{STATE_WORDS[state]}</small>
              )}
            </span>
          </a>
          {asking?.tag === tag ? (
            <fieldset
              className="who-made who-ask"
              aria-label={`Change to ${name}?`}
              onKeyDown={(event) => {
                // Escape leaves the question, not the list around it.
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                setAsking(null);
              }}
            >
              <p className="small">{ASK[asking.what](name)}</p>
              <div className="actions">
                <Button ref={stay} variant="secondary" onClick={() => setAsking(null)}>
                  Stay here
                </Button>
                <Button onClick={() => open(tag)}>Change</Button>
              </div>
            </fieldset>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const AWAY_WORDS: Readonly<Record<Away | 'starting', (name: string) => { title: string; text: string }>> = {
  starting: (name) => ({
    title: `${name} is starting again`,
    text: 'This page goes on by itself in a moment.',
  }),
  down: (name) => ({
    title: `${name} is not running`,
    text: 'Nothing of it can be shown until it runs again on its computer. This page then goes on by itself.',
  }),
  removed: (name) => ({
    title: `This device was removed from ${name}`,
    text: 'Somebody signed it out on that company’s own page. To let it in again, sign this device out here and sign in with a new code.',
  }),
  unknown: () => ({
    title: 'This company is not here any more',
    text: 'It was taken off this address. Its own page, on the computer it runs on, may still work.',
  }),
};

/** Said instead of the app, or over it when it was in use, so half-written words are still there afterwards. */
function CompanyAway({ why, over }: { why: Away | 'starting'; over: boolean }) {
  const companies = useCompanies();
  const ref = useRef<HTMLDialogElement>(null);
  const { title, text } = AWAY_WORDS[why](companies?.here?.name ?? 'This company');
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const others = companies?.list.filter((one) => one.tag !== companies.here?.tag) ?? [];
  const body = (
    <div className="offline-body">
      <Mark />
      <h1 className="offline-title">{title}</h1>
      <p role="status">{text}</p>
      {others.length > 0 ? (
        <section aria-labelledby="other-companies">
          <h2 id="other-companies">Your other companies</h2>
          <CompanyRows of={others} />
        </section>
      ) : null}
    </div>
  );
  if (!over) return <main className="offline company-away">{body}</main>;
  return (
    <dialog
      ref={ref}
      className="offline company-away"
      aria-label={title}
      // Escape does not hide it: nothing behind it works until the company is back.
      onCancel={(event) => event.preventDefault()}
    >
      {body}
    </dialog>
  );
}
