import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type BaseLocationHook, Route, Router, Switch } from 'wouter';
import { own } from '../api/place';
import type { BrowserSession, SignedIn } from '../api/session';
import { CallScreenRoute, SCREEN_ROUTE } from '../screen/route';
import { SignIn } from '../screens/SignIn';
import { ApprovalsProvider } from './approvals';
import { aroundNav } from './around-nav';
import { CompaniesProvider } from './companies';
import { LiveNowProvider } from './live-now';
import { OfflineGate } from './Offline';
import type { Reachability } from './reachability';
import { ReceptionistsProvider } from './receptionists';
import { Shell } from './Shell';
import { ScopeProvider } from './scope';
import { type Selection, SelectionProvider, type Services, ServicesProvider } from './services';
import { UnreadProvider } from './unread';

export interface AppProps {
  services: Services;
  /** The location hook; tests pass `memoryLocation().hook`. Defaults to the browser address. */
  location?: BaseLocationHook;
  /** The path the app is served under: `/ui` on the operator listener, empty in `vite dev` and tests. */
  base?: string;
  /** The fetch the sign-in screen posts the pairing code with; tests pass a fake. */
  fetch?: typeof fetch;
  /** The page is open on the computer itself, so it asks to be let in without a code (PANT-3561). */
  thisComputer?: boolean;
  /** Whether the install answers; with it, the offline screen covers the app while it does not. */
  reachability?: Reachability;
  /** The install's address for the offline screen; defaults to the page's own host. */
  host?: string;
}

const CHOSEN = 'cardea-receptionist';

/**
 * The receptionist last worked with in this browser, so a reload stays with it. Whose conversations are listed is the
 * scope's (`scope.tsx`), not this.
 */
function lastChosen(): string | null {
  // A booking notice or a meeting's notes name their receptionist in the address: #<receptionist>/<request>, …/notes.
  const linked = /^#([^/]+)\/(?:bk_[^/]+|notes)$/.exec(window.location.hash)?.[1];
  if (linked) return linked;
  try {
    return own.get(CHOSEN);
  } catch {
    return null;
  }
}

function keepChosen(slug: string) {
  try {
    own.set(CHOSEN, slug);
  } catch {
    // Without storage a reload begins with the first one.
  }
}

/** Signed out (no token, or a 401 cleared it): the sign-in screen. Signed in: the shell. */
export function App({ services, location, base, fetch, thisComputer, reachability, host }: AppProps) {
  const [slug, setSlug] = useState<string | null>(lastChosen);
  const selection = useMemo<Selection>(
    () => ({
      slug,
      select: (next) => {
        keepChosen(next);
        setSlug(next);
      },
    }),
    [slug],
  );
  const { session } = services;
  const token = useSyncExternalStore(session.subscribe, session.token, session.token);

  // Once in, a later sign-out stays signed out until the person presses the button.
  const wasIn = useRef(false);
  if (token !== null) wasIn.current = true;

  const offline = reachability ? <OfflineGate reachability={reachability} host={host ?? window.location.host} /> : null;

  if (token === null) {
    const keep = (record: SignedIn, remember: boolean) => {
      const browser = session as Partial<BrowserSession>;
      if (browser.signedIn) browser.signedIn(record, remember);
      else session.set(record.token);
    };
    return (
      <>
        <SignIn
          onSignedIn={keep}
          fetch={fetch}
          door={services.door !== undefined}
          here={thisComputer === true ? (wasIn.current ? 'ask' : 'now') : undefined}
        />
        {offline}
      </>
    );
  }

  const app = (
    <ServicesProvider services={services}>
      <ApprovalsProvider>
        <SelectionProvider selection={selection}>
          <UnreadProvider>
            <Router hook={location} base={base} aroundNav={aroundNav}>
              <Switch>
                {/* The call screen is a window of its own, without the shell's navigation (s24-screen-shell). */}
                <Route path={SCREEN_ROUTE}>
                  <CallScreenRoute />
                </Route>
                <Route>
                  <ReceptionistsProvider>
                    <ScopeProvider>
                      <LiveNowProvider>
                        <Shell />
                      </LiveNowProvider>
                    </ScopeProvider>
                  </ReceptionistsProvider>
                </Route>
              </Switch>
            </Router>
          </UnreadProvider>
        </SelectionProvider>
      </ApprovalsProvider>
    </ServicesProvider>
  );
  return (
    <>
      {services.door ? (
        <CompaniesProvider door={services.door} leave={services.leave}>
          {app}
        </CompaniesProvider>
      ) : (
        app
      )}
      {offline}
    </>
  );
}
