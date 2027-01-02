import { useSyncExternalStore } from 'react';
import { repositoryUrl } from '../../../receptionist/src/project';
import { SETUP_PATH } from '../screens/setup-paths';
import type { DemoClient } from './client';
import { EXAMPLE_BRAND } from './examples';

export const DEMO_TITLE = 'Demo: example data and scripted replies';
export const INSTALL_LINK = `${repositoryUrl()}#readme`;
export const TRY_SETUP = 'Try the setup';

/**
 * At the top of every screen: this is a demo of an invented business already set up, nothing leaves the page,
 * the step-by-step setup to try (PANT-3734), and how to get the real thing.
 */
export function DemoBanner({ client }: { client: DemoClient }) {
  const off = useSyncExternalStore(client.subscribe, client.offScript, client.offScript);
  return (
    <aside className="demo-banner" aria-label="Demo">
      <strong>{DEMO_TITLE}.</strong> {EXAMPLE_BRAND} is an invented business, already set up. Nothing leaves this page:
      no key, no calls.{' '}
      {off ? 'The demo follows one set of choices, so the steps after a different choice are the usual ones. ' : null}
      <a href={`#${SETUP_PATH}`}>{TRY_SETUP}</a>, or to set up your own,{' '}
      <a href={INSTALL_LINK} rel="noreferrer" target="_blank">
        get Cardea
      </a>
      .
    </aside>
  );
}
