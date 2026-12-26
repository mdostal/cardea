// The frame around every screen. The menu has eight entries (PANT-3419, PANT-3521): Home, Talk, Conversations, Calendar,
// Contacts, Assistants and Settings; an entry with several screens shows them as tabs above the screen.
// Narrow (360 to 420 px, the design width): one column, the bottom navigation with the first four entries, and
// More for the rest (PANT-2739). From 900 px: two panes, the menu on the left and the screen on the right.
// The top bar holds the mark, the receptionist switcher, the install and devices links, "Pop out"
// and "Sign out"; the call alert banner sits above every screen.
import { useEffect, useRef, useState } from 'react';
import { Link, matchRoute, Redirect, Route, Switch, useLocation, useRouter } from 'wouter';
import { untrustedAt } from '../api/operations';
import { signOut } from '../api/sign-out';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { CallAlerts } from '../notify/CallAlerts';
import { DEVICES_PATH, Devices } from '../screens/Devices';
import { INSTALL_PATH, InstallHint } from '../screens/InstallHint';
import { START_PATH, Start } from '../setup/Start';
import { SETUP_HELPER } from '../setup/setup-helper';
import { InstallCard } from './InstallCard';
import { MoreItem } from './MoreSheet';
import { useMediaQuery, WIDE } from './media';
import { PendingNotice } from './PendingNotice';
import { HOME, LIVE_PATH, OLD_CHARACTER_PATH, routes, type Section, sectionMatches, sections } from './routes';
import { SHOW_SHORTCUTS, Shortcuts } from './Shortcuts';
import { useSelection, useServices } from './services';
import { chooseTheme, savedTheme, type Theme } from './theme';
import { useUnread } from './unread';
import { useDocumentTitle } from './useDocumentTitle';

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
  const { path, label, badge: Badge } = section;
  const { count } = useUnread();
  const badge = section.screens.some((screen) => screen.path === BADGED) && count ? count : null;
  return (
    <li>
      <Link href={path} aria-current={active ? 'page' : undefined}>
        {label}
        {Badge ? <Badge /> : null}
        {badge ? (
          <span className="badge nav-badge" data-unread={badge}>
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

function Switcher() {
  const { client, setupPath = START_PATH } = useServices();
  const { slug, select } = useSelection();
  /** Each with its business name, operator text that arrives in the answer's `untrusted` part. */
  const [list, setList] = useState<readonly { slug: string; name: string }[] | null>(null);
  /** Where the operator was when the list was read: a list read before the first receptionist was made is old. */
  const [readAt, setReadAt] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [location, navigate] = useLocation();
  const here = useRef(location);
  here.current = location;
  // A new install has no receptionist yet (PANT-3320): Home sends the operator to the start page once
  // (PANT-3394), and the list is read again on every move until the first one was created.
  const none = list?.length === 0;
  const reread = none ? location : null;
  const sentToSetup = useRef(false);

  useEffect(() => {
    if (!none || location !== HOME || readAt !== HOME || sentToSetup.current) return;
    sentToSetup.current = true;
    navigate(setupPath, { replace: true });
  }, [none, location, readAt, navigate, setupPath]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reread` changes only to read the list again.
  useEffect(() => {
    let live = true;
    const from = here.current;
    client.call('receptionist.list', {}).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        // The setup helper only holds the setup talk (PANT-3461): it is not a receptionist to choose.
        const all = result.data.receptionists.map((one, index) => ({
          slug: one.slug,
          name: untrustedAt(result.untrusted, `receptionists[${index}].brand`)?.text || one.slug,
        }));
        setList(all.filter((one) => one.slug !== SETUP_HELPER));
        setReadAt(from);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [client, reread]);

  useEffect(() => {
    const first = list?.[0];
    if (!first || list.some((r) => r.slug === slug)) return;
    // A booking notice opens #<receptionist>/<request>. Only select a receptionist this session can see.
    const linked = /^#([^/]+)\/bk_[^/]+$/.exec(window.location.hash)?.[1];
    select(list.find((r) => r.slug === linked)?.slug ?? first.slug);
  }, [list, slug, select]);

  if (failed) return <StatusLine tone="warn">Receptionists unavailable</StatusLine>;
  if (!list || list.length === 0) return null;
  // One receptionist: nothing to choose, so its name is enough.
  if (list.length === 1) return <span className="shell-who">{list[0]?.name}</span>;
  return (
    <label>
      <span className="sr-only">Receptionist </span>
      <select className="field" value={slug ?? ''} onChange={(event) => select(event.target.value)}>
        {list.map((r) => (
          <option key={r.slug} value={r.slug}>
            {r.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function SignOutButton() {
  const { client, session } = useServices();
  const [busy, setBusy] = useState(false);
  // Signing out clears the session, and the app shows the sign-in screen.
  const onClick = async () => {
    setBusy(true);
    await signOut(client, session);
  };
  return (
    <Button variant="secondary" disabled={busy} onClick={onClick}>
      Sign out
    </Button>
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
  const menu = useRef<HTMLDetailsElement>(null);
  const [location] = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a move to another screen closes the menu.
  useEffect(() => {
    menu.current?.removeAttribute('open');
  }, [location]);
  useEffect(() => {
    const away = (event: Event) => {
      const open = menu.current;
      if (!open?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        open.removeAttribute('open');
        open.querySelector('summary')?.focus();
      } else if (event.target instanceof Node && !open.contains(event.target)) open.removeAttribute('open');
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', away);
    };
  }, []);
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

function popOut(base: string) {
  window.open(`${base}${LIVE_PATH}`, POPOUT_NAME, POPOUT_FEATURES);
}

export function Shell() {
  const { base } = useRouter();
  const wide = useMediaQuery(WIDE);
  const poppedOut = typeof window !== 'undefined' && window.name === POPOUT_NAME;
  const open = useActiveSection();
  useDocumentTitle(useScreenLabel(open));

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
    <main className="shell-main">
      <CallAlerts />
      <PendingNotice />
      <SectionTabs section={open} />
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
      {/* Install guidance under Home, until Cardea is installed or put away. */}
      <Route path={HOME}>
        <InstallCard />
      </Route>
    </main>
  );

  return (
    <div className={wide ? 'shell wide' : 'shell'} data-layout={wide ? 'two-pane' : 'one-column'}>
      <header className="shell-top">
        <span className="brand">
          <Mark />
          Cardea
        </span>
        <Switcher />
        <AccountMenu
          onPopOut={poppedOut ? null : () => popOut(base)}
          onShortcuts={wide ? () => window.dispatchEvent(new Event(SHOW_SHORTCUTS)) : null}
        />
      </header>
      {/* The screen keeps its place in both layouts, so turning a tablet loses no half-typed line. */}
      {wide ? <aside aria-label="Navigation pane">{nav}</aside> : null}
      {main}
      {wide ? null : nav}
      <Shortcuts />
    </div>
  );
}
