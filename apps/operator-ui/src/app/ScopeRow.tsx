// The row to the right of the company (s34, PANT-3817): Everyone, then the receptionists by group, each with its own
// face. On Conversations it says whose are listed. A page that shows one receptionist at a time has the same faces
// without Everyone and marks the one it shows. It is one Tab stop with the arrows inside; arrows only move the focus,
// so a list is not read again at each step. It is not drawn for one receptionist, on a phone (`PhoneBar`), or on the
// pages about the whole Cardea.
import { type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react';
import { Link } from 'wouter';
import { Button } from '../components/Button';
import { Face, Faces, LIVE_WORDS, LiveWord } from './Face';
import { useLiveNow } from './live-now';
import type { Receptionist } from './receptionists';
import { EVERYONE, GROUPS, type GroupId, groupOf, groupWho, twoLines, useScope } from './scope';

/** More faces than this do not fit in a row: the groups are drawn, and the chosen one opens its faces. */
export const MOST_FACES = 7;

/** Moves the focus along the row; the entry that has it is the one Tab comes back to. */
function onArrows(event: KeyboardEvent<HTMLUListElement>) {
  const picks = [...event.currentTarget.querySelectorAll<HTMLElement>('.who-face')];
  const here = picks.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowRight: here + 1, ArrowLeft: here - 1, Home: 0, End: picks.length - 1 }[event.key];
  if (here < 0 || to === undefined) return;
  event.preventDefault();
  picks[Math.min(picks.length - 1, Math.max(0, to))]?.focus();
}

export function ScopeRow({ onFind }: { onFind(): void }) {
  const { page, company, companies, who, worked, href, choose } = useScope();
  const { busy } = useLiveNow();
  const [stop, setStop] = useState<string | null>(null);
  const one = page === 'one';
  // A page of one receptionist belongs to the company that one works for.
  const home = one ? companies.find((co) => co.receptionists.some(({ slug }) => slug === worked?.slug)) : company;
  const all = home?.receptionists ?? (one ? [] : companies.flatMap((co) => co.receptionists));
  if (page === 'whole' || all.length < 2) return null;
  const big = all.length > MOST_FACES;
  const current = one ? (worked?.slug ?? null) : who;

  const liveOf = (some: readonly Receptionist[]) => {
    const n = some.filter(({ slug }) => busy.has(slug)).length;
    return n === 0 ? '' : `, ${n} in a conversation now`;
  };

  const pick = (to: string, label: string, children: ReactNode, className = 'who-face') => {
    const shared = {
      className,
      'data-who': to,
      'aria-current': current === to ? ('true' as const) : undefined,
      tabIndex: (stop ?? current) === to ? 0 : -1,
      onFocus: () => setStop(to),
      onBlur: () => setStop(null),
    };
    // Read as one name; what is drawn is the same words in two lines.
    const inside = (
      <>
        <span className="sr-only">{label}</span>
        <span className="who-shown" aria-hidden="true">
          {children}
        </span>
      </>
    );
    if (one)
      return (
        <button type="button" {...shared} onClick={() => choose(to, home)}>
          {inside}
        </button>
      );
    // The press keeps the place on the page; only the list changes.
    const onClick = (event: MouseEvent) => {
      if (current === to) event.preventDefault();
    };
    return (
      <Link href={href(to, home)} {...shared} onClick={onClick}>
        {inside}
      </Link>
    );
  };
  const face = (receptionist: Receptionist) => {
    const { name: first, job } = twoLines(receptionist);
    return (
      <li key={receptionist.slug}>
        {pick(
          receptionist.slug,
          `${receptionist.name}${busy.has(receptionist.slug) ? LIVE_WORDS : ''}`,
          <>
            <Face one={receptionist} live={busy.has(receptionist.slug)} />
            <span>
              <b>{first}</b>
              {job || busy.has(receptionist.slug) ? (
                <small>
                  {job}
                  <LiveWord of={[receptionist]} />
                </small>
              ) : null}
            </span>
          </>,
        )}
      </li>
    );
  };
  const groups = GROUPS.map((group) => ({ ...group, members: all.filter((r) => groupOf(r) === group.id) })).filter(
    ({ members }) => members.length > 0,
  );
  const opened = (id: GroupId, members: readonly Receptionist[]) =>
    !big || current === groupWho(id) || members.some(({ slug }) => slug === current);

  return (
    <div className="who-bar">
      <nav aria-label={one ? 'Whose page this is' : 'Whose conversations'}>
        <ul onKeyDown={onArrows}>
          {one ? (
            <li className="who-lead small muted">
              <span>
                Showing <b>{worked?.name}</b>
              </span>
            </li>
          ) : (
            <li>
              {pick(
                EVERYONE,
                `Everyone, ${all.length} receptionists${liveOf(all)}`,
                <>
                  <Faces of={all} />
                  <span>
                    <b>Everyone</b>
                    <small>
                      {all.length} receptionists
                      <LiveWord of={all} count />
                    </small>
                  </span>
                </>,
              )}
            </li>
          )}
          {groups.map(({ id, name: label, members }) => (
            <li key={id} className="who-group">
              <ul aria-label={label}>
                {!one && (big || (groups.length > 1 && members.length > 1)) ? (
                  <li>
                    {pick(
                      groupWho(id),
                      `${label}, ${members.length} together${liveOf(members)}`,
                      <span>
                        {label}
                        {big ? ` ${members.length}` : ''}
                        {big ? <LiveWord of={members} count /> : null}
                      </span>,
                      'who-face who-group-name',
                    )}
                  </li>
                ) : null}
                {opened(id, members) ? members.map(face) : null}
              </ul>
            </li>
          ))}
        </ul>
      </nav>
      {big ? (
        <Button variant="quiet" aria-haspopup="dialog" onClick={onFind}>
          Find
        </Button>
      ) : null}
    </div>
  );
}
