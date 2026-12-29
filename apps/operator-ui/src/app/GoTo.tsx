// "Find a page" (PANT-3612): Ctrl K (or Command K) opens a box that goes to any screen, any part of Settings, or
// another receptionist, by typing a few letters. It only opens pages: nothing is approved or changed from here.
import { type KeyboardEvent as KeyPress, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'wouter';
import { customizeRolePath } from '../customize/paths';
import { DEVICES_PATH } from '../screens/Devices';
import {
  BOOKINGS_PATH,
  CONNECTIONS_PATH,
  EVERY_PATH,
  PHONE_PATH,
  reconfigurePath,
  SETUP_PATH,
  SHARE_PATH,
  THINKING_PATH,
  VOICES_PATH,
  WHERE_PATH,
} from '../screens/Settings';
import { RULES_PATH } from '../screens/YourRules';
import { useReceptionists } from './receptionists';
import { sections } from './routes';
import { EVERYONE, GROUPS, groupOf, groupWho, useScope } from './scope';
import { useSelection } from './services';

/** Sent by the button in the top bar. */
export const SHOW_GO_TO = 'cardea:go-to';
/** More matches than this are not a list to pick from. */
const MOST = 9;

interface Place {
  id: string;
  title: string;
  about: string;
  /** Other words a person may type for it. */
  words: string;
  path?: string;
  receptionist?: string;
  /** Conversations of everyone or a group, with the company's part of the address. */
  scope?: { who: string; company: string };
}

const WORDS: Readonly<Record<string, string>> = {
  '/insights': 'figures numbers statistics report who did what missed',
};

const PLACES: readonly Place[] = [
  ...sections.flatMap((section) =>
    section.screens.map((screen) => ({
      id: screen.path,
      title: screen.label,
      about: screen.label === section.label ? 'Page' : section.label,
      words: WORDS[screen.path] ?? '',
      path: screen.path,
    })),
  ),
  ...(
    [
      [reconfigurePath('booking'), 'Connect your calendar', 'cal.com calendly google booking meetings'],
      [PHONE_PATH, 'Get a phone number', 'line call plivo telnyx twilio'],
      [RULES_PATH, 'Your rules', 'sellers urgent forward block'],
      [BOOKINGS_PATH, 'Bookings', 'ask me first book at once points'],
      [THINKING_PATH, 'How it thinks', 'model quick deep'],
      [CONNECTIONS_PATH, 'Connections', 'phone calendar model email slack'],
      [VOICES_PATH, 'How it runs', 'voices models speech cost speed'],
      [WHERE_PATH, 'Where it runs', 'server host backup update address'],
      [SHARE_PATH, 'Improve for others', 'share'],
      [EVERY_PATH, 'Every setting', 'advanced raw technical'],
      [SETUP_PATH, 'Add another receptionist', 'new create setup'],
      [DEVICES_PATH, 'Devices', 'sign in phone tokens'],
    ] as const
  ).map(([path, title, words]) => ({
    id: path,
    title,
    about: path === reconfigurePath('booking') ? 'Calendar' : path === PHONE_PATH ? 'Phone numbers' : 'Settings',
    words,
    path,
  })),
];

/** Every word typed must start a word of the place; a match in the title comes before one in the other words. */
export function findPlaces(places: readonly Place[], typed: string): Place[] {
  const wanted = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const starts = (text: string) => {
    const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
    return wanted.every((one) => words.some((word) => word.startsWith(one)));
  };
  const inTitle = places.filter((place) => starts(place.title));
  const elsewhere = places.filter(
    (place) => !inTitle.includes(place) && starts(`${place.title} ${place.about} ${place.words}`),
  );
  return [...inTitle, ...elsewhere].slice(0, MOST);
}

function Finder({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [, navigate] = useLocation();
  const { slug } = useSelection();
  const { companies, several, choose } = useScope();
  const [location] = useLocation();
  const { list } = useReceptionists();
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const places = useMemo<Place[]>(() => {
    const own = slug
      ? [
          {
            id: 'voice',
            title: 'Voice, manner and face',
            about: 'Settings',
            words: 'customize first words opening line face',
            path: customizeRolePath(slug),
          },
        ]
      : [];
    const others = (list ?? [])
      .filter((one) => one.slug !== slug)
      .map((one) => ({
        id: `r:${one.slug}`,
        title: one.name,
        about: 'Switch to this receptionist',
        words: `${one.organisation} receptionist switch`,
        receptionist: one.slug,
      }));
    const together = !several
      ? []
      : companies.flatMap((company) => {
          if (company.receptionists.length < 2) return [];
          const at = company.name ? ` at ${company.name}` : '';
          const groups = GROUPS.map((group) => ({
            ...group,
            size: company.receptionists.filter((one) => groupOf(one) === group.id).length,
          })).filter(({ size }) => size > 1 && size < company.receptionists.length);
          return [{ who: EVERYONE, title: `Everyone${at}` }]
            .concat(groups.map((group) => ({ who: groupWho(group.id), title: `${group.name}${at}` })))
            .map(({ who, title }) => ({
              id: `s:${company.key}:${who}`,
              title,
              about: location === '/insights' ? 'Insights together' : 'Conversations together',
              words: 'company conversations all',
              scope: { who, company: company.key },
            }));
        });
    return [...PLACES, ...own, ...others, ...together];
  }, [slug, list, companies, several, location]);
  const found = findPlaces(places, typed);
  const chosen = Math.min(at, found.length - 1);

  const go = (place: Place | undefined) => {
    if (!place) return;
    onClose();
    if (place.receptionist) {
      const company = companies.find((one) => one.receptionists.some((r) => r.slug === place.receptionist));
      choose(place.receptionist, company);
    } else if (place.scope)
      choose(
        place.scope.who,
        companies.find((one) => one.key === place.scope?.company),
      );
    else if (place.path) navigate(place.path);
  };
  const onKeyDown = (event: KeyPress<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (found.length > 0) setAt((chosen + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      go(found[chosen]);
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop; Escape closes the dialog natively.
    <dialog
      ref={ref}
      className="go-to"
      aria-label="Find a page"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="go-to-box">
        <input
          type="text"
          className="field"
          role="combobox"
          aria-label="Find a page"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={found[chosen] ? `${id}-${chosen}` : undefined}
          autoComplete="off"
          placeholder="Where to? Type a page, a setting or a receptionist"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
        />
        <div id={`${id}-list`} role="listbox" aria-label="Pages">
          {found.map((place, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the box above has the keys (Enter opens the marked one).
            <div
              key={place.id}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === chosen}
              onClick={() => go(place)}
            >
              <span>{place.title}</span>
              <span className="small muted">{place.about}</span>
            </div>
          ))}
        </div>
        <p className="small muted" aria-live="polite">
          {found.length === 0 ? 'Nothing by that name.' : 'Up and down to choose, Enter to open, Escape to close.'}
        </p>
      </div>
    </dialog>
  );
}

export function GoTo() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k')
        return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setOpen(true);
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener(SHOW_GO_TO, show);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener(SHOW_GO_TO, show);
    };
  }, []);
  return open ? createPortal(<Finder onClose={() => setOpen(false)} />, document.body) : null;
}
