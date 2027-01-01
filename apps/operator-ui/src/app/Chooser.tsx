// Choosing a company and a receptionist (s34, PANT-3817; it replaces the menu of PANT-3519): companies on the left,
// the receptionists of the chosen one on the right, a search over all of them on top. Renaming, adding another and the
// separate Cardeas of this computer (PANT-3663, D140) are here too. With several receptionists it opens from the
// company at the head of the menu and from the bar under the header on a phone; with one it opens from the top bar,
// where that one stands, and Everyone and the groups are not drawn.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'wouter';
import type { Installs } from '../api/person';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { addAnotherPath } from '../screens/setup-paths';
import { START_PATH } from '../setup/Start';
import { CompanyRows, DOWN_POLL_MS, useCompanies } from './companies';
import { Face, Faces, LIVE_WORDS, LiveWord } from './Face';
import { useLiveNow } from './live-now';
import { PANES, useMediaQuery } from './media';
import { useLeave } from './motion';
import { RenameReceptionist } from './RenameReceptionist';
import { type Receptionist, useReceptionists } from './receptionists';
import { HOME } from './routes';
import { SeparateCardeas } from './SeparateCardeas';
import { type Company, EVERYONE, GROUPS, groupOf, groupWho, twoLines, useScope } from './scope';
import { useSelection, useServices } from './services';
import { Tile } from './Tile';

export const APART_NOTE =
  'Receptionists here can share public knowledge. For a company, or a personal line, that must stay apart, set up a separate install.';

/** The same where one address serves several companies: each of them is one already. */
export const DOOR_NOTE =
  'Your companies share nothing with each other: each has its own receptionists, keys and memory.';

/** The first receptionist worked with: the one in a booking notice, else the first; none at all goes to setup. */
export function useFirstChoice() {
  const { setupPath = START_PATH } = useServices();
  const { slug, select } = useSelection();
  const { list, readAt, reload } = useReceptionists();
  const [location, navigate] = useLocation();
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
}

const count = (n: number) => (n === 1 ? '1 receptionist' : `${n} receptionists`);
const companyName = (company: Company | null) => company?.name || 'No company name';

/** Whose the page is, in the two lines a button shows: the company, and who. */
function useNow(): { company: string; who: string; picture: ReactNode } {
  const { page, company, companies, who, chosen, worked, several } = useScope();
  const { busy } = useLiveNow();
  const place = useCompanies();
  if (page === 'scoped' && several && chosen.length !== 1) {
    const group = GROUPS.find((one) => groupWho(one.id) === who);
    return {
      company: company ? companyName(company) : 'All companies here',
      who: group?.name ?? 'Everyone',
      picture: <Faces of={chosen} />,
    };
  }
  const one = page === 'scoped' ? (chosen[0] ?? worked) : worked;
  const of = page === 'whole' ? company : companies.find((co) => co.receptionists.some((r) => r.slug === one?.slug));
  if (page === 'whole' && several)
    return {
      company: companyName(of ?? null),
      who: place?.several ? 'All of this company' : 'All of this Cardea',
      picture: <Tile name={(place?.several ? place.here?.name : of?.name) ?? ''} />,
    };
  return {
    company: of?.name ?? '',
    who: one?.name ?? '',
    picture: one ? <Face one={one} live={busy.has(one.slug)} /> : null,
  };
}

/** In the top bar, for an install with one receptionist and while something is set up. */
export function TopChoice({ onOpen }: { onOpen(): void }) {
  const { list, failed } = useReceptionists();
  const { worked, companies } = useScope();
  const place = useCompanies();
  const outer = place?.several ? place.here?.name : undefined;
  // The way to another company stays, whatever this one has or answers.
  if (failed && !outer) return <StatusLine tone="warn">Receptionists unavailable</StatusLine>;
  const now = worked ?? list?.[0];
  if (!now && !outer) return null;
  const company = outer ?? companies.find((co) => co.receptionists.some((r) => r.slug === now?.slug))?.name;
  return (
    <button type="button" className="who-open" data-receptionist={now?.slug} aria-haspopup="dialog" onClick={onOpen}>
      <span className="who-now">
        {company ? <span className={outer ? 'who-org who-place' : 'who-org'}>{company}</span> : null}
        {now ? (
          <>
            <span className="sr-only"> Receptionist: </span>
            <span className="shell-who">{now.name}</span>
          </>
        ) : (
          <span className="sr-only">. Change company</span>
        )}
      </span>
    </button>
  );
}

/** At the head of the menu, for several receptionists: the company, and how many work for it. */
export function CompanyChoice({ onOpen }: { onOpen(): void }) {
  const { page, company, companies, worked } = useScope();
  const mine = companies.find((co) => co.receptionists.some((r) => r.slug === worked?.slug));
  const of = page === 'one' ? (mine ?? company) : company;
  const inner = of ? companyName(of) : 'All companies here';
  const place = useCompanies();
  const outer = place?.several ? place.here?.name : undefined;
  const name = outer ?? inner;
  const all = (of ? [of] : companies).flatMap((co) => co.receptionists);
  return (
    <button
      type="button"
      className="who-open company-open"
      data-receptionist={worked?.slug}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <Tile name={name} />
      <span className="who-now">
        <span className="company-name">{name}</span>
        <span className="small muted">
          {outer && companies.length > 1 ? `${inner} · ` : ''}
          {count(all.length)}
          <LiveWord of={all} count />
        </span>
      </span>
      <span className="sr-only">. Change company or receptionist</span>
    </button>
  );
}

/** Under the header on a phone: whose page this is, in one bar that opens the sheet. */
export function PhoneBar({ onOpen }: { onOpen(): void }) {
  const { worked, companies } = useScope();
  const { company, who, picture } = useNow();
  const place = useCompanies();
  const outer = place?.several ? place.here?.name : undefined;
  return (
    <button
      type="button"
      className="who-open phone-bar"
      data-receptionist={worked?.slug}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      {picture}
      <span className="who-now">
        <span className="small muted">
          {outer ? (companies.length > 1 ? `${outer} · ${company}` : outer) : company}
        </span>
        <span className="shell-who">{who}</span>
      </span>
      <LiveWord of={companies.flatMap((co) => co.receptionists)} count />
      <span className="sr-only">. Change</span>
    </button>
  );
}

function Pick({ one, current, about, onPick }: { one: Receptionist; current: boolean; about: string; onPick(): void }) {
  const [renaming, setRenaming] = useState(false);
  const live = useLiveNow().busy.has(one.slug);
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
  const { name } = twoLines(one);
  return (
    <li className="who-row">
      <button
        type="button"
        className="who-pick"
        data-receptionist={one.slug}
        aria-current={current ? 'true' : undefined}
        onClick={onPick}
      >
        <Face one={one} live={live} />
        <span className="sr-only">
          {one.name}
          {live ? LIVE_WORDS : ''}
        </span>
        <span className="who-words" aria-hidden="true">
          {name}
          {about || live ? (
            <small>
              {about}
              <LiveWord of={[one]} />
            </small>
          ) : null}
        </span>
      </button>
      <Button ref={button} variant="quiet" aria-label={`Rename ${one.name}`} onClick={() => setRenaming(true)}>
        Rename
      </Button>
    </li>
  );
}

export function Chooser({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const title = useId();
  const { person, door } = useServices();
  const place = useCompanies();
  const outer = place?.several ? place : null;
  const { reload } = useReceptionists();
  const { companies, company, several, page, who, worked, choose } = useScope();
  const panes = useMediaQuery(PANES);
  const mine = companies.find((co) => co.receptionists.some((r) => r.slug === worked?.slug)) ?? null;
  const [seen, setSeen] = useState<string | null>((page === 'one' ? mine : company)?.key ?? null);
  const [typed, setTyped] = useState('');
  /** The other Cardeas of this computer, asked each time this opens; nothing is shown until the answer says so. */
  const [installs, setInstalls] = useState<Installs>({ shown: false });
  const opener = useRef<Element | null>(null);
  const leave = useLeave(ref);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    opener.current = document.activeElement;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    // On a phone the box would bring up the keyboard over the list.
    if (panes) box.current?.focus();
  }, [panes]);
  useEffect(() => {
    // Another window may have added or renamed one.
    void reload();
    // Where one address serves several companies, it has its own list.
    if (door) return;
    let live = true;
    person.installs().then(
      (answer) => live && setInstalls(answer),
      () => live && setInstalls({ shown: false }),
    );
    return () => {
      live = false;
    };
  }, [person, door, reload]);
  const check = place?.check;
  useEffect(() => {
    if (!check) return;
    void check();
    const timer = setInterval(() => void check(), DOWN_POLL_MS);
    return () => clearInterval(timer);
  }, [check]);

  const close = () => {
    onClose();
    if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
  };
  const take = (to: string, of: Company | null) => {
    close();
    choose(to, of);
  };

  const words = typed.trim().toLowerCase();
  const open = companies.find((co) => co.key === seen) ?? companies[0] ?? null;
  const shown = (words === '' && open ? [open] : companies).flatMap((co) =>
    co.receptionists.map((one) => ({ one, of: co })),
  );
  const found = shown.filter(({ one, of }) =>
    `${one.name} ${twoLines(one).job} ${of.name}`.toLowerCase().includes(words),
  );
  const scoped = page === 'scoped';
  const groups = GROUPS.map((group) => ({
    ...group,
    members: found.filter(({ one }) => groupOf(one) === group.id),
  })).filter(({ members }) => members.length > 0);
  const together = words === '' && several && (open?.receptionists.length ?? 0) > 1;

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop; Escape closes the dialog natively.
    <dialog
      ref={ref}
      className="chooser"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        leave(close);
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const edge = event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        if (x < edge.left || x > edge.right || y < edge.top || y > edge.bottom) leave(close);
      }}
    >
      <h2 id={title} className="sr-only">
        Choose a company and a receptionist
      </h2>
      <div className="chooser-head">
        <input
          ref={box}
          type="search"
          className="field"
          aria-label="Find a company or a receptionist"
          placeholder="Find a company or a receptionist"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button variant="quiet" onClick={() => leave(close)}>
          Close
        </Button>
      </div>
      <div className="chooser-body">
        <div className="chooser-companies">
          {outer ? (
            <section aria-label="Companies">
              <h3>Companies</h3>
              <CompanyRows
                of={outer.list.filter(({ name }) => name.toLowerCase().includes(words))}
                onHere={() => leave(close)}
              />
            </section>
          ) : null}
          {outer && companies.length < 2 ? null : (
            <section aria-label={outer ? `In ${outer.here?.name}` : 'Companies'}>
              <h3>{outer ? `In ${outer.here?.name}` : companies.length === 1 ? 'Company' : 'Companies'}</h3>
              <ul>
                {companies.map((co) => (
                  <li key={co.key}>
                    <button
                      type="button"
                      className="who-pick company-pick"
                      aria-pressed={words === '' && co.key === open?.key}
                      onClick={() => {
                        setTyped('');
                        setSeen(co.key);
                        const only = co.receptionists.length === 1 ? co.receptionists[0] : undefined;
                        if (only && companies.length > 1) take(only.slug, co);
                      }}
                    >
                      <Tile name={co.name} />
                      <span className="who-words">
                        {companyName(co)}
                        <small>
                          {count(co.receptionists.length)}
                          <LiveWord of={co.receptionists} count />
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
                {companies.length > 1 ? (
                  <li>
                    <button
                      type="button"
                      className="who-pick company-pick"
                      aria-current={scoped && company === null ? 'true' : undefined}
                      onClick={() => take(EVERYONE, null)}
                    >
                      <Faces of={companies.flatMap((co) => co.receptionists)} />
                      <span className="who-words">
                        All companies here<small>Their conversations in one list</small>
                      </span>
                    </button>
                  </li>
                ) : null}
              </ul>
            </section>
          )}
          {installs.shown ? <SeparateCardeas others={installs.others} canAdd={installs.can_add} /> : null}
        </div>
        <section className="chooser-people" aria-label="Receptionists">
          {together ? (
            <button
              type="button"
              className="who-pick"
              data-who={EVERYONE}
              aria-current={scoped && who === EVERYONE && company?.key === open?.key ? 'true' : undefined}
              onClick={() => take(EVERYONE, open)}
            >
              <Faces of={open?.receptionists ?? []} />
              <span className="who-words">
                Everyone<small>{!scoped ? 'Opens Conversations' : open?.name ? `At ${open.name}` : ''}</small>
              </span>
            </button>
          ) : null}
          {groups.map(({ id, name, members }) => (
            <section key={id} aria-label={name}>
              {several ? <h3>{name}</h3> : null}
              <ul>
                {together && groups.length > 1 && members.length > 1 ? (
                  <li>
                    <button
                      type="button"
                      className="who-pick"
                      data-who={groupWho(id)}
                      aria-current={scoped && who === groupWho(id) && company?.key === open?.key ? 'true' : undefined}
                      onClick={() => take(groupWho(id), open)}
                    >
                      <Faces of={members.map(({ one }) => one)} />
                      <span className="who-words">
                        All {members.length} <span className="sr-only">in {name} </span>together
                      </span>
                    </button>
                  </li>
                ) : null}
                {members.map(({ one, of }) => (
                  <Pick
                    key={one.slug}
                    one={one}
                    current={one.slug === (scoped && several ? who : worked?.slug)}
                    about={[twoLines(one).job, words === '' ? '' : of.name].filter(Boolean).join(' · ')}
                    onPick={() => take(one.slug, of)}
                  />
                ))}
              </ul>
            </section>
          ))}
          {found.length === 0 && words !== '' ? <p>Nobody by that name.</p> : null}
          {words === '' ? (
            <Link
              href={addAnotherPath(open?.name ? open.receptionists[0]?.slug : undefined)}
              className="who-add"
              onClick={onClose}
            >
              Add another receptionist
              {companies.length > 1 && open?.name ? <span className="sr-only"> for {open.name}</span> : null}
            </Link>
          ) : null}
          <p className="small muted">{door ? DOOR_NOTE : APART_NOTE}</p>
        </section>
      </div>
    </dialog>,
    document.body,
  );
}
