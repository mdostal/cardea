// The frame around every screen. Narrow (360 to 420 px, the design width): one column, the bottom
// navigation: the screens where the daily flows start, and More for the rest (PANT-2739). From 900 px: two
// panes, every screen in the navigation on the left and the screen on the right.
// The top bar holds the mark, the receptionist switcher, the install and devices links, "Pop out"
// and "Sign out"; the call alert banner sits above every screen.
import { type ComponentType, useEffect, useRef, useState } from 'react';
import { Link, Redirect, Route, Switch, useLocation, useRoute, useRouter } from 'wouter';
import type { ReceptionistSummary } from '../api/operations';
import { signOut } from '../api/sign-out';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { CallAlerts } from '../notify/CallAlerts';
import { DEVICES_PATH, Devices } from '../screens/Devices';
import { INSTALL_PATH, InstallHint } from '../screens/InstallHint';
import { START_PATH, Start } from '../setup/Start';
import { InstallCard } from './InstallCard';
import { MoreItem } from './MoreSheet';
import { useMediaQuery, WIDE } from './media';
import { PendingNotice } from './PendingNotice';
import { HOME, OLD_CHARACTER_PATH, routes } from './routes';
import { useSelection, useServices } from './services';
import { useUnread } from './unread';

export const POPOUT_NAME = 'cardea-live';
export const POPOUT_FEATURES = 'popup,width=400,height=720';

/** On a phone: the bottom bar, and what More opens. */
const bar = routes.filter((route) => route.bar);
const more = routes.filter((route) => !route.bar);

/** The messages link carries the unread count. */
const BADGED = '/messages';

function NavItem({
  path,
  pattern,
  label,
  badge: Badge,
}: {
  path: string;
  pattern?: string;
  label: string;
  badge?: ComponentType;
}) {
  const [active] = useRoute(pattern ?? path);
  const { count } = useUnread();
  const badge = path === BADGED && count ? count : null;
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

function Switcher() {
  const { client, setupPath = START_PATH } = useServices();
  const { slug, select } = useSelection();
  const [list, setList] = useState<readonly ReceptionistSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [location, navigate] = useLocation();
  // A new install has no receptionist yet (PANT-3320): Live sends the operator to the start page once
  // (PANT-3394), and the list is read again on every move until the first one was created.
  const none = list?.length === 0;
  const reread = none ? location : null;
  const sentToSetup = useRef(false);

  useEffect(() => {
    if (!none || location !== HOME || sentToSetup.current) return;
    sentToSetup.current = true;
    navigate(setupPath, { replace: true });
  }, [none, location, navigate, setupPath]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reread` changes only to read the list again.
  useEffect(() => {
    let live = true;
    client.call('receptionist.list', {}).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        setList(result.data.receptionists);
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
  return (
    <label>
      <span className="small muted">Receptionist </span>
      <select className="field" value={slug ?? ''} onChange={(event) => select(event.target.value)}>
        {list.map((r) => (
          <option key={r.slug} value={r.slug}>
            {r.slug}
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

function popOut(base: string) {
  window.open(`${base}${HOME}`, POPOUT_NAME, POPOUT_FEATURES);
}

export function Shell() {
  const { base } = useRouter();
  const wide = useMediaQuery(WIDE);
  const poppedOut = typeof window !== 'undefined' && window.name === POPOUT_NAME;

  const nav = (
    <nav aria-label="Main">
      <ul className="nav">
        {(wide ? routes : bar).map((route) => (
          <NavItem key={route.path} path={route.path} pattern={route.pattern} label={route.label} badge={route.badge} />
        ))}
        {wide ? null : <MoreItem items={more} />}
      </ul>
    </nav>
  );

  const main = (
    <main className="shell-main">
      <CallAlerts />
      <PendingNotice />
      {/* The dashboard: install guidance above the live panel until Cardea is installed or put away. */}
      <Route path={HOME}>
        <InstallCard />
      </Route>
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
        <div className="shell-actions">
          <Link href={INSTALL_PATH} className="small">
            Install
          </Link>
          <Link href={DEVICES_PATH} className="small">
            Devices
          </Link>
          {poppedOut ? null : (
            <Button variant="secondary" onClick={() => popOut(base)}>
              Pop out
            </Button>
          )}
          <SignOutButton />
        </div>
      </header>
      {/* The screen keeps its place in both layouts, so turning a tablet loses no half-typed line. */}
      {wide ? <aside aria-label="Navigation pane">{nav}</aside> : null}
      {main}
      {wide ? null : nav}
    </div>
  );
}
