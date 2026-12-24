// The browser demo (PANT-3399): the real app on the demo client, for people who have not installed
// Cardea. `cardea demo` serves this build on their own machine; the same files can be hosted as a
// static page, so the address is a hash route and nothing is asked of a server. No service worker,
// no sign-in, no network: the demo client answers every call in the page.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useHashLocation } from 'wouter/use-hash-location';
import { createMemorySession } from '../api/session';
import { App } from '../app/App';
import type { Services } from '../app/services';
import { SETUP_PATH } from '../screens/Settings';
import { createDemoClient } from './client';
import { DemoBanner } from './DemoBanner';
import '../styles/tokens.css';
import '../styles/base.css';
import './demo.css';

// The recording follows Step by step. The alternative chat needs a real model.
if (!window.location.hash) window.history.replaceState(null, '', `#${SETUP_PATH}`);

const client = createDemoClient({ delayMs: 150 });
const services: Services = {
  session: createMemorySession('demo'),
  client,
  openStream: () => ({ close() {} }),
};

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <DemoBanner client={client} />
      <App services={services} location={useHashLocation} />
    </StrictMode>,
  );
}
