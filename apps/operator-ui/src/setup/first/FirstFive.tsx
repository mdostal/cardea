// The first five minutes (PANT-3527): one page with four named places, each at its own address: Your company, Your
// receptionist, Talk and Connect. What the page gathered is kept in this browser and the draft on the server, so
// it can be left and picked up again; /start alone opens the place last used.
//
// PANT-3618: going on to a later place slides the page in from the side it lies on (back slides the other way), and
// the step just finished gets its check drawn. The first place drawn after opening the page slides nothing.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Redirect, useRoute } from 'wouter';
import { own } from '../../api/place';
import { CheckIcon } from '../../components/icons';
import { SETUP_PATH } from '../../screens/Settings';
import { CHAT_PATH, START_STEPS, START_TALK, START_TYPE, TALK_SETUP_PATH } from '../paths';
import { CompanyPlace } from './CompanyPlace';
import { ConnectPlace } from './ConnectPlace';
import { ReceptionistPlace } from './ReceptionistPlace';
import { First, type FirstState, loadFirst, PLACES, saveFirst } from './state';
import { TalkPlace } from './TalkPlace';

export const FIRST_TITLE = 'Set up your receptionist';
const LAST_KEY = 'cardea-first-five-place';

export function FirstFive() {
  const [, params] = useRoute<{ page?: string }>('/start/:page?');
  const page = params?.page;
  const [state, setState] = useState<FirstState>(loadFirst);
  const change = useCallback((patch: Partial<FirstState> | ((old: FirstState) => Partial<FirstState>)) => {
    setState((old) => {
      const next = { ...old, ...(typeof patch === 'function' ? patch(old) : patch) };
      saveFirst(next);
      return next;
    });
  }, []);
  const place = PLACES.find((one) => one.path === `/start/${page}`);
  useEffect(() => {
    if (place) own.set(LAST_KEY, place.path);
  }, [place]);
  const at = place ? PLACES.indexOf(place) : -1;
  const before = useRef(at);
  const [went, setWent] = useState<{ from: number; to: number } | null>(null);
  // Before paint, so the new place never shows still for a frame before it slides.
  useLayoutEffect(() => {
    if (at < 0) return;
    if (before.current >= 0 && before.current !== at) setWent({ from: before.current, to: at });
    before.current = at;
  }, [at]);
  const direction = went && went.to === at ? (went.to > went.from ? 'forward' : 'back') : undefined;

  if (!place) {
    const last = own.get(LAST_KEY);
    return <Redirect to={PLACES.find((one) => one.path === last)?.path ?? PLACES[0].path} replace />;
  }
  return (
    <First.Provider value={{ state, change }}>
      <section aria-labelledby="first-title" className="first">
        <h1 id="first-title">{FIRST_TITLE}</h1>
        <nav aria-label="Setup places">
          <ol className="first-places">
            {PLACES.map((one, i) => (
              <li key={one.path}>
                <Link href={one.path} aria-current={one === place ? 'page' : undefined}>
                  <span
                    className="first-step"
                    aria-hidden="true"
                    data-just-done={direction === 'forward' && went && i >= went.from && i < at ? 'yes' : undefined}
                  >
                    {i < PLACES.indexOf(place) ? <CheckIcon /> : i + 1}
                  </span>
                  {one.label}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
        <div className="first-slide" key={place.path} data-went={direction}>
          {place.path === PLACES[0].path ? (
            <CompanyPlace />
          ) : place.path === PLACES[1].path ? (
            <ReceptionistPlace />
          ) : place.path === PLACES[2].path ? (
            <TalkPlace />
          ) : (
            <ConnectPlace />
          )}
        </div>
        <div className="start-others">
          <Link href={TALK_SETUP_PATH}>{START_TALK}</Link>
          <span className="small muted">About 15 minutes by voice. Cardea asks, and writes your receptionist.</span>
          <details>
            <summary>Other ways</summary>
            <ul className="start-other" aria-label="Other ways">
              <li>
                <Link href={CHAT_PATH}>{START_TYPE}</Link>
              </li>
              <li>
                <Link href={SETUP_PATH}>{START_STEPS}</Link>
              </li>
            </ul>
          </details>
        </div>
      </section>
    </First.Provider>
  );
}
