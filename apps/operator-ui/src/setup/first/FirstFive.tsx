// The first five minutes (PANT-3527): one page with four named places, each at its own address: Your company, Your
// receptionist, Talk and Connect. What the page gathered is kept in this browser and the draft on the server, so
// it can be left and picked up again; /start alone opens the place last used.
import { useCallback, useEffect, useState } from 'react';
import { Link, Redirect, useRoute } from 'wouter';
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
    if (place) localStorage.setItem(LAST_KEY, place.path);
  }, [place]);

  if (!place) {
    const last = localStorage.getItem(LAST_KEY);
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
                  <span className="first-step" aria-hidden="true">
                    {i < PLACES.indexOf(place) ? <CheckIcon /> : i + 1}
                  </span>
                  {one.label}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
        {place.path === PLACES[0].path ? (
          <CompanyPlace />
        ) : place.path === PLACES[1].path ? (
          <ReceptionistPlace />
        ) : place.path === PLACES[2].path ? (
          <TalkPlace />
        ) : (
          <ConnectPlace />
        )}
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
