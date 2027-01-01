// The frame around every screen. The menu entries (PANT-3419, PANT-3521, PANT-3659) are in `routes.tsx`: Home, Talk,
// Conversations, Meetings, Calendar, Contacts, Insights, Knowledge, Assistants, Phone numbers and Settings; an entry with several screens shows them as tabs above the screen.
// Narrow (360 to 420 px, the design width): one column, the bottom navigation with the first four entries, and
// More for the rest (PANT-2739). From 700 px the menu sits beside the screen: from 700 to 1023 px as a narrow rail of
// icons with their names under them, from 1024 px as the full side menu (PANT-3645).
// The top bar holds the mark and the menu with the install and devices links, "Pop out" and "Sign out". With one
// receptionist its name stands there too (on a phone one line, PANT-3645). With several (s34) the company is at the
// head of the menu and the row of faces to its right, above the screen; on a phone both are one bar under the header.
// The call alert banner sits above every screen.

import { useEffect, useRef, useState } from 'react';
import { Link, matchRoute, Redirect, Route, Switch, useLocation, useRouter } from 'wouter';
import { ownName } from '../api/place';
import { signOut } from '../api/sign-out';
import { Button } from '../components/Button';
import { PageIcon } from '../components/EmptyState';
import { MenuIcon, SearchIcon } from '../components/icons';
import { Mark } from '../components/Mark';
import { CallAlerts } from '../notify/CallAlerts';
import { DEVICES_PATH, Devices } from '../screens/Devices';
import { INSTALL_PATH, InstallHint } from '../screens/InstallHint';
import { START_PATH, Start } from '../setup/Start';
import { Chooser, CompanyChoice, PhoneBar, TopChoice, useFirstChoice } from './Chooser';
import { ConversationTabs } from './ConversationTabs';
import { useCompanies } from './companies';
import { ForHolder } from './ForHolder';
import { GoTo, SHOW_GO_TO } from './GoTo';
import { type Held, held } from './holding';
import { InstallCard } from './InstallCard';
import { MoreItem } from './MoreSheet';
import { FULL_MENU, PANES, useMediaQuery } from './media';
import { useRise } from './motion';
import { NewVersion } from './NewVersion';
import { PendingNotice } from './PendingNotice';
import { RestartNotice } from './RestartNotice';
import { useReceptionists } from './receptionists';
import { HOME, LIVE_PATH, OLD_CHARACTER_PATH, routes, type Section, sectionMatches, sections } from './routes';
import { ScopeRow } from './ScopeRow';
import { SHOW_SHORTCUTS, Shortcuts } from './Shortcuts';
import { useScope } from './scope';
import { useServices } from './services';
import { chooseTheme, savedTheme, type Theme } from './theme';
import { useUnread } from './unread';
import { useDocumentTitle } from './useDocumentTitle';
import { useKeptFocus } from './useKeptFocus';
import { useMenu } from './useMenu';

export const POPOUT_NAME = 'cardea-live';
export const POPOUT_FEATURES = 'popup,width=400,height=720';

/** On a phone: the bottom bar, and what More opens. */
const bar = sections.filter((section) => section.bar);
const more = sections.filter((section) => !section.bar);

/** The entry holding Messages carries the unread count. */
const BADGED = '/messages';

function useActiveSection(): Section | undefined {
  const { parser } = useRouter();
  const [location] = useLocation();
  return sections.find((section) => sectionMatches(section, (pattern) => matchRoute(parser, pattern, location)[0]));
}

function NavItem({ section, active }: { section: Section; active: boolean }) {
  const { path, label, icon, badge: Badge } = section;
  const { count } = useUnread();
  const badge = section.screens.some((screen) => screen.path === BADGED) && count ? count : null;
  // The count pops once each time it goes up (PANT-3618); the new key replays the pop.
  const rises = useRise(badge ?? 0, count !== null);
  return (
    <li>
      <Link href={path} aria-current={active ? 'page' : undefined}>
        <MenuIcon name={icon} />
        <span>{label}</span>
        {Badge ? <Badge /> : null}
        {badge ? (
          <span key={rises} className={rises ? 'badge nav-badge pop' : 'badge nav-badge'} data-unread={badge}>
            <span aria-hidden="true">{badge}</span>
            <span className="sr-only">, {badge} unread</span>
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** The open screen's own name, for the browser tab. */
function useScreenLabel(section: Section | undefined): string | undefined {
  const { parser } = useRouter();
  const [location] = useLocation();
  const screen = section?.screens.find((one) => matchRoute(parser, one.pattern ?? one.path, location)[0]);
  if (screen) return screen.label;
  if (location.startsWith(START_PATH)) return 'Set up';
  if (location === DEVICES_PATH) return 'Devices';
  return location === INSTALL_PATH ? 'Install the app' : undefined;
}

/** The screens of the open entry, as tabs, when it has more than one. */
function SectionTabs({ section }: { section: Section | undefined }) {
  const { parser } = useRouter();
  const [location] = useLocation();
  const { count } = useUnread();
  if (!section || section.screens.length < 2) return null;
  if (section.path === '/calls') return <ConversationTabs section={section} location={location} />;
  // A page inside Settings has its own way back; the tabs would only stand between it and its title.
  if (section.path === '/settings' && /^\/settings\/./.test(location)) return null;
  return (
    <nav aria-label={`${section.label} screens`} className="section-tabs">
      <ul>
        {section.screens.map((screen) => {
          const [active] = matchRoute(parser, screen.pattern ?? screen.path, location);
          const unread = screen.path === BADGED && count ? count : null;
          return (
            <li key={screen.path}>
              <Link href={screen.path} aria-current={active ? 'page' : undefined}>
                {screen.label}
                {unread ? <span className="sr-only">, {unread} unread</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const SIGN_OUT_ASK: Readonly<Record<Held, string>> = {
  talk: 'A conversation is open here. Signing out ends your part in it.',
  words: 'Something you wrote here is not sent or saved yet. Signing out loses it.',
};

function SignOutButton() {
  const { client, session, door } = useServices();
  const all = useCompanies()?.several === true;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Held | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) stay.current?.focus();
  }, [asking]);
  const proceed = async () => {
    setAsking(null);
    setBusy(true);
    await signOut(client, session, door);
  };
  // Signing out clears the session, and the app shows the sign-in screen.
  const onClick = () => {
    const what = held();
    if (what === null) return void proceed();
    setAsking(what);
  };
  const label = all ? 'Sign out of all companies' : 'Sign out';
  return (
    <>
      <Button ref={trigger} variant="secondary" disabled={busy} onClick={onClick}>
        {label}
      </Button>
      {asking ? (
        <fieldset
          className="who-made who-ask"
          aria-label={`${label}?`}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setAsking(null);
            trigger.current?.focus();
          }}
        >
          <p className="small">{SIGN_OUT_ASK[asking]}</p>
          <div className="actions">
            <Button
              ref={stay}
              variant="secondary"
              onClick={() => {
                setAsking(null);
                trigger.current?.focus();
              }}
            >
              Stay here
            </Button>
            <Button disabled={busy} onClick={() => void proceed()}>
              {label}
            </Button>
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

function ThemeChoice() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  return (
    <label className="theme-choice">
      Colours
      <select
        className="field"
        value={theme}
        onChange={(event) => {
          const next = event.target.value as Theme;
          setTheme(next);
          chooseTheme(next);
        }}
      >
        <option value="device">As the device</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}

/** What is used less, one tap away: the live view in its own window, the app, the devices and signing out. */
function AccountMenu({ onPopOut, onShortcuts }: { onPopOut: (() => void) | null; onShortcuts: (() => void) | null }) {
  const menu = useMenu();
  return (
    <details className="account" ref={menu}>
      <summary>Menu</summary>
      <div className="account-menu">
        {onPopOut ? (
          <Button variant="secondary" onClick={onPopOut}>
            Pop out the live view
          </Button>
        ) : null}
        <Link href={INSTALL_PATH}>Install the app</Link>
        <Link href={DEVICES_PATH}>Devices</Link>
        {onShortcuts ? (
          <Button variant="secondary" onClick={onShortcuts}>
            Keyboard shortcuts
          </Button>
        ) : null}
        <ThemeChoice />
        <SignOutButton />
      </div>
    </details>
  );
}

/**
 * After a move to another page the focus goes to its title, so a screen reader says where one is and the next Tab
 * starts there. Not on the first page, and not where the new page already put the focus in a box of its own.
 */
function useArrival() {
  const [location] = useLocation();
  const last = useRef(location);
  useEffect(() => {
    if (last.current === location) return;
    last.current = location;
    const main = document.getElementById('main');
    const at = document.activeElement;
    if (!main || (at instanceof HTMLElement && at.matches('input, textarea, select') && main.contains(at))) return;
    const title = main.querySelector<HTMLElement>(location.startsWith(START_PATH) ? 'h2, h1' : 'h1') ?? main;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }, [location]);
}

function popOut(base: string) {
  window.open(`${base}${LIVE_PATH}`, ownName(POPOUT_NAME), POPOUT_FEATURES);
}

export function Shell() {
  const { base } = useRouter();
  const wide = useMediaQuery(PANES);
  const rail = useMediaQuery(FULL_MENU) === false && wide;
  const poppedOut = typeof window !== 'undefined' && window.name === ownName(POPOUT_NAME);
  const open = useActiveSection();
  useFirstChoice();
  const scope = useScope();
  const label = useScreenLabel(open);
  const whose = !scope.several || scope.page === 'whole' ? '' : scope.page === 'one' ? scope.worked?.name : scope.name;
  const door = useCompanies();
  const company = door?.several ? door.here?.name : undefined;
  useDocumentTitle([label, whose, company].filter(Boolean).join(' · ') || undefined);
  useArrival();
  useKeptFocus();
  // Setting up is one thing at a time: the menu waits until it is done or left (PANT-3612).
  const [location] = useLocation();
  const settingUp = location === START_PATH || location.startsWith(`${START_PATH}/`);
  const someone = (useReceptionists().list?.length ?? 0) > 0;
  const [choosing, setChoosing] = useState(false);
  const choose = () => setChoosing(true);
  const several = scope.several && !settingUp;

  const nav = (
    <nav aria-label="Main">
      <ul className="nav">
        {(wide ? sections : bar).map((section) => (
          <NavItem key={section.path} section={section} active={section === open} />
        ))}
        {wide ? null : <MoreItem items={more} />}
      </ul>
    </nav>
  );

  const main = (
    <main className="shell-main" id="main" tabIndex={-1}>
      <div className="shell-notices">
        <NewVersion />
        <RestartNotice />
        <CallAlerts />
        <PendingNotice />
      </div>
      <SectionTabs section={open} />
      <PageIcon.Provider value={open?.icon}>
        <ForHolder>
          <Switch>
            {routes.map(({ path, pattern, screen }) => (
              <Route key={path} path={pattern ?? path}>
                {screen}
              </Route>
            ))}
            <Route path={`${START_PATH}/:page?`}>
              <Start />
            </Route>
            <Route path={INSTALL_PATH}>
              <InstallHint />
            </Route>
            <Route path={DEVICES_PATH}>
              <Devices />
            </Route>
            <Route path={OLD_CHARACTER_PATH}>
              <Redirect to="/characters" replace />
            </Route>
            <Route>
              <Redirect to={HOME} replace />
            </Route>
          </Switch>
        </ForHolder>
      </PageIcon.Provider>
      {/* Install guidance under Home, until Cardea is installed or put away. */}
      <Route path={HOME}>
        <InstallCard />
      </Route>
    </main>
  );

  return (
    <div
      className={[
        'shell',
        wide ? 'wide' : null,
        rail ? 'rail' : null,
        settingUp ? 'setting-up' : null,
        several ? 'several' : null,
      ]
        .filter(Boolean)
        .join(' ')}
      data-layout={rail ? 'rail' : wide ? 'two-pane' : 'one-column'}
    >
      <a className="skip-link" href="#main">
        Skip to the page
      </a>
      <header className="shell-top">
        <span className="brand">
          <Mark />
          <span className="brand-word">Cardea</span>
        </span>
        {several ? null : <TopChoice onOpen={choose} />}
        {settingUp || !wide || rail ? null : (
          <button
            type="button"
            className="go-to-open"
            aria-haspopup="dialog"
            onClick={() => window.dispatchEvent(new Event(SHOW_GO_TO))}
          >
            <SearchIcon />
            <span>Find a page</span>
            <kbd>Ctrl K</kbd>
          </button>
        )}
        {settingUp && someone ? (
          <Link href={HOME} className="btn btn-quiet">
            Leave setup
          </Link>
        ) : null}
        <AccountMenu
          onPopOut={poppedOut ? null : () => popOut(base)}
          onShortcuts={wide ? () => window.dispatchEvent(new Event(SHOW_SHORTCUTS)) : null}
        />
      </header>
      {/* The screen keeps its place in both layouts, so turning a tablet loses no half-typed line. */}
      {wide && !settingUp ? (
        <aside aria-label="Navigation pane">
          {several ? <CompanyChoice onOpen={choose} /> : null}
          {nav}
          {rail ? null : (
            <button
              type="button"
              className="nav-keys small"
              aria-haspopup="dialog"
              onClick={() => window.dispatchEvent(new Event(SHOW_SHORTCUTS))}
            >
              <span>
                <kbd>J</kbd> <kbd>K</kbd> next, previous
              </span>
              <span>
                <kbd>/</kbd> search
              </span>
              <span>
                <kbd>?</kbd> all shortcuts
              </span>
            </button>
          )}
        </aside>
      ) : null}
      {several ? wide ? <ScopeRow onFind={choose} /> : <PhoneBar onOpen={choose} /> : null}
      {main}
      {wide || settingUp ? null : nav}
      <Shortcuts />
      <GoTo />
      {choosing ? <Chooser onClose={() => setChoosing(false)} /> : null}
    </div>
  );
}
