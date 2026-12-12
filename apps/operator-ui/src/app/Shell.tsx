// The frame around every screen. Narrow (360 to 420 px, the design width): one column, the bottom
// navigation. From 900 px: two panes, the navigation on the left and the screen on the right.
// The top bar holds the mark, the receptionist switcher and "Pop out".
import { type ComponentType, useEffect, useState } from 'react';
import { Link, Redirect, Route, Switch, useRoute } from 'wouter';
import type { ReceptionistSummary } from '../api/operations';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { useMediaQuery, WIDE } from './media';
import { PendingNotice } from './PendingNotice';
import { HOME, routes } from './routes';
import { useSelection, useServices } from './services';

export const POPOUT_NAME = 'cardea-live';
export const POPOUT_FEATURES = 'popup,width=400,height=720';

function NavItem({ path, label, badge: Badge }: { path: string; label: string; badge?: ComponentType }) {
  const [active] = useRoute(path);
  return (
    <li>
      <Link href={path} aria-current={active ? 'page' : undefined}>
        {label}
        {Badge ? <Badge /> : null}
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
          <NavItem key={route.path} path={route.path} label={route.label} badge={route.badge} />
        ))}
      </ul>
    </nav>
  );

  const main = (
    <main className="shell-main">
      <PendingNotice />
      <Switch>
        {routes.map(({ path, screen }) => (
          <Route key={path} path={path}>
            {screen}
          </Route>
        ))}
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
