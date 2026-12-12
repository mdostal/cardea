import { useMemo, useState } from 'react';
import { type BaseLocationHook, Router } from 'wouter';
import { ApprovalsProvider } from './approvals';
import { Shell } from './Shell';
import { type Selection, SelectionProvider, type Services, ServicesProvider } from './services';

export interface AppProps {
  services: Services;
  /** The location hook; tests pass `memoryLocation().hook`. Defaults to the browser address. */
  location?: BaseLocationHook;
}

export function App({ services, location }: AppProps) {
  const [slug, setSlug] = useState<string | null>(null);
  const selection = useMemo<Selection>(() => ({ slug, select: setSlug }), [slug]);
  return (
    <ServicesProvider services={services}>
      <ApprovalsProvider>
        <SelectionProvider selection={selection}>
          <Router hook={location}>
            <Shell />
          </Router>
        </SelectionProvider>
      </ApprovalsProvider>
    </ServicesProvider>
  );
}
