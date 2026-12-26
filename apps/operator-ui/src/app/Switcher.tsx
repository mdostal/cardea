// The menu at the top (PANT-3519): the business once, and under it the receptionist on screen by its own name.
// Opened, it lists the receptionists, by business when there are several, renames each and adds another one for the
// same business. A business that must stay apart belongs in an install of its own (D10, D58), and the menu says so.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { addAnotherPath } from '../screens/setup-paths';
import { START_PATH } from '../setup/Start';
import { RenameReceptionist } from './RenameReceptionist';
import { byOrganisation, type Receptionist, useReceptionists } from './receptionists';
import { HOME } from './routes';
import { useSelection, useServices } from './services';
import { useMenu } from './useMenu';

export const APART_NOTE =
  'Receptionists here can share public knowledge. For a company that must stay apart, set up a separate install.';

function Row({ one, current, onPick }: { one: Receptionist; current: boolean; onPick(): void }) {
  const [renaming, setRenaming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!renaming && back.current) button.current?.focus();
    back.current = renaming;
  }, [renaming]);
  if (renaming)
    return (
      <li>
        <RenameReceptionist one={one} onDone={() => setRenaming(false)} />
      </li>
    );
  return (
    <li className="who-row">
      <button
        type="button"
        className="who-pick"
        data-receptionist={one.slug}
        aria-current={current ? 'true' : undefined}
        onClick={onPick}
      >
        <span className="who-tick" aria-hidden="true">
          {current ? '✓' : ''}
        </span>
        <span>{one.name}</span>
      </button>
      <Button ref={button} variant="quiet" aria-label={`Rename ${one.name}`} onClick={() => setRenaming(true)}>
        Rename
      </Button>
    </li>
  );
}

export function Switcher() {
  const { setupPath = START_PATH } = useServices();
  const { slug, select } = useSelection();
  const { list, readAt, failed, reload } = useReceptionists();
  const [location, navigate] = useLocation();
  const menu = useMenu();
  /** The rows are drawn while the menu is open, so a half-typed name does not wait in a closed one. */
  const [open, setOpen] = useState(false);
  const none = list?.length === 0;
  const sentToSetup = useRef(false);
  const askedFor = useRef<string | null>(null);

  // A new install has no receptionist yet: Home sends the operator to the start page once (PANT-3394).
  useEffect(() => {
    if (!none || location !== HOME || readAt !== HOME || sentToSetup.current) return;
    sentToSetup.current = true;
    navigate(setupPath, { replace: true });
  }, [none, location, readAt, navigate, setupPath]);

  useEffect(() => {
    const first = list?.[0];
    if (!first || list.some((r) => r.slug === slug)) return;
    // One just made is chosen before the list knows it: read the list once more before falling back to the first.
    if (slug !== null && askedFor.current !== slug) {
      askedFor.current = slug;
      void reload();
      return;
    }
    // A booking notice opens #<receptionist>/<request>. Only select a receptionist this session can see.
    const linked = /^#([^/]+)\/bk_[^/]+$/.exec(window.location.hash)?.[1];
    select(list.find((r) => r.slug === linked)?.slug ?? first.slug);
  }, [list, slug, select, reload]);

  if (failed) return <StatusLine tone="warn">Receptionists unavailable</StatusLine>;
  if (!list || list.length === 0) return null;
  const groups = byOrganisation(list);
  const now = list.find((one) => one.slug === slug) ?? list[0];
  const organisation = groups.find((group) => group.receptionists.some((one) => one.slug === now?.slug))?.name;
  const close = () => {
    menu.current?.removeAttribute('open');
    menu.current?.querySelector('summary')?.focus();
  };
  return (
    <details
      className="who"
      ref={menu}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        // Another window may have added or renamed one.
        if (event.currentTarget.open) void reload();
      }}
    >
      <summary data-receptionist={now?.slug}>
        <span className="who-now">
          {organisation ? <span className="who-org">{organisation}</span> : null}
          <span className="sr-only"> Receptionist: </span>
          <span className="shell-who">{now?.name}</span>
        </span>
      </summary>
      {open ? (
        <section className="who-menu" aria-label="Receptionists">
          {groups.map((group) => {
            const heading = group.name || 'No business name';
            return (
              <section key={group.key} aria-label={groups.length > 1 ? heading : 'Choose a receptionist'}>
                {groups.length > 1 ? <h2>{heading}</h2> : null}
                <ul>
                  {group.receptionists.map((one) => (
                    <Row
                      key={one.slug}
                      one={one}
                      current={one.slug === now?.slug}
                      onPick={() => {
                        select(one.slug);
                        close();
                      }}
                    />
                  ))}
                </ul>
                <Link
                  href={addAnotherPath(group.name ? group.receptionists[0]?.slug : undefined)}
                  className="who-add"
                  onClick={close}
                >
                  Add another receptionist
                  {groups.length > 1 && group.name ? <span className="sr-only"> for {group.name}</span> : null}
                </Link>
              </section>
            );
          })}
          <p className="small muted">{APART_NOTE}</p>
        </section>
      ) : null}
    </details>
  );
}
