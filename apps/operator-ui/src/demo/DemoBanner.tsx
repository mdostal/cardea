import { useSyncExternalStore } from 'react';
import type { DemoClient } from './client';

export const DEMO_TITLE = 'Demo: example data and scripted replies';
export const INSTALL_LINK = 'https://github.com/mdostal/cardea#readme';

/** Always on screen: this is a demo, nothing is set up, and how to get the real thing. */
export function DemoBanner({ client }: { client: DemoClient }) {
  const off = useSyncExternalStore(client.subscribe, client.offScript, client.offScript);
  return (
    <aside className="demo-banner" aria-label="Demo">
      <strong>{DEMO_TITLE}.</strong> Nothing here is set up and nothing leaves this page: no key, no calls.{' '}
      {off ? 'The demo follows one set of choices, so the steps after a different choice are the usual ones. ' : null}
      <a href={INSTALL_LINK} rel="noreferrer" target="_blank">
        Install Cardea
      </a>{' '}
      to set up your own.
    </aside>
  );
}
