import { useMemo, useState, useSyncExternalStore } from 'react';
import { type BaseLocationHook, Router } from 'wouter';
import type { BrowserSession, SignedIn } from '../api/session';
import { SignIn } from '../screens/SignIn';
import { ApprovalsProvider } from './approvals';
import { Shell } from './Shell';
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
}

/** Signed out (no token, or a 401 cleared it): the sign-in screen. Signed in: the shell. */
export function App({ services, location, base, fetch }: AppProps) {
  const [slug, setSlug] = useState<string | null>(null);
  const selection = useMemo<Selection>(() => ({ slug, select: setSlug }), [slug]);
  const { session } = services;
  const token = useSyncExternalStore(session.subscribe, session.token, session.token);

  if (token === null) {
    const keep = (record: SignedIn, remember: boolean) => {
      const browser = session as Partial<BrowserSession>;
      if (browser.signedIn) browser.signedIn(record, remember);
      else session.set(record.token);
    };
    return <SignIn onSignedIn={keep} fetch={fetch} />;
  }

  return (
    <ServicesProvider services={services}>
      <ApprovalsProvider>
        <SelectionProvider selection={selection}>
          <UnreadProvider>
            <Router hook={location} base={base}>
              <Shell />
            </Router>
          </UnreadProvider>
        </SelectionProvider>
      </ApprovalsProvider>
    </ServicesProvider>
  );
}
