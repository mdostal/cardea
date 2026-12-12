// The frame around every screen. Narrow (360 to 420 px, the design width): one column, the bottom
// navigation. From 900 px: two panes, the navigation on the left and the screen on the right.
// The top bar holds the mark, the receptionist switcher, the install page link and "Pop out"; the
// call alert banner sits above every screen.
import { useEffect, useState } from 'react';
import { Link, Redirect, Route, Switch, useRoute } from 'wouter';
import type { ReceptionistSummary } from '../api/operations';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { CallAlerts } from '../notify/CallAlerts';
import { INSTALL_PATH, InstallHint } from '../screens/InstallHint';
import { useMediaQuery, WIDE } from './media';
import { HOME, routes } from './routes';
import { useSelection, useServices } from './services';
import { useUnread } from './unread';

export const POPOUT_NAME = 'cardea-live';
export const POPOUT_FEATURES = 'popup,width=400,height=720';

/** The messages link carries the unread count. */
const BADGED = '/messages';

function NavItem({ path, pattern, label }: { path: string; pattern?: string; label: string }) {
  const [active] = useRoute(pattern ?? path);
  const { count } = useUnread();
  const badge = path === BADGED && count ? count : null;
  return (
    <li>
      <Link href={path} aria-current={active ? 'page' : undefined}>
        {label}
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
  const { client } = useServices();
  const { slug, select } = useSelection();
  const [list, setList] = useState<readonly ReceptionistSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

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
  }, [client]);

  useEffect(() => {
    const first = list?.[0];
    if (first && (slug === null || !list.some((r) => r.slug === slug))) select(first.slug);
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

function popOut() {
  window.open(HOME, POPOUT_NAME, POPOUT_FEATURES);
}

export function Shell() {
  const wide = useMediaQuery(WIDE);
  const poppedOut = typeof window !== 'undefined' && window.name === POPOUT_NAME;

  const nav = (
    <nav aria-label="Main">
      <ul className="nav">
        {routes.map((route) => (
          <NavItem key={route.path} path={route.path} pattern={route.pattern} label={route.label} />
        ))}
      </ul>
    </nav>
  );

  const main = (
    <main className="shell-main">
      <CallAlerts />
      <Switch>
        {routes.map(({ path, pattern, screen }) => (
          <Route key={path} path={pattern ?? path}>
            {screen}
          </Route>
        ))}
        <Route path={INSTALL_PATH}>
          <InstallHint />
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
        <Link href={INSTALL_PATH} className="small">
          Install
        </Link>
        {poppedOut ? null : (
          <Button variant="secondary" onClick={popOut}>
            Pop out
          </Button>
        )}
      </header>
      {wide ? (
        <>
          <aside aria-label="Navigation pane">{nav}</aside>
          {main}
        </>
      ) : (
        <>
          {main}
          {nav}
        </>
      )}
    </div>
  );
}
