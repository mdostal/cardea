import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createOperationsClient } from './api/client';
import { createDoor } from './api/door';
import { openEventStream } from './api/events';
import { createPersonClient } from './api/person';
import { atDoor, browserStorage, pageBase } from './api/place';
import { completeHere, createBrowserSession, createMemorySession, onThisComputer, type Session } from './api/session';
import { shareStreams } from './api/shared-stream';
import { App } from './app/App';
import { createReachability } from './app/reachability';
import { registerServiceWorker } from './app/service-worker';
import type { Services } from './app/services';
import { applyTheme, savedTheme } from './app/theme';
import { captureInstallPrompt } from './screens/InstallHint';
import './styles/tokens.css';
import './styles/base.css';
import './styles/motion.css';

// In `vite dev` the proxy supplies the real bearer, so the session holds a stand-in that the proxy
// replaces. A production build signs in with a pairing code from `cardea ui pair` and keeps the token
// in `sessionStorage`, or in `localStorage` when "stay signed in" was ticked.
const session: Session = import.meta.env.DEV
  ? createMemorySession('dev-proxy')
  : createBrowserSession(browserStorage());

const base = pageBase();

// The offline screen: shown while the install does not answer (S12.02). The app asks once at start
// (an installed app opens from the service worker even away from its network), and again whenever a
// call gets no answer at all.
const reachability = createReachability({ session });
void reachability.check();

const onNetworkError = () => void reachability.check();
const door = atDoor() ? createDoor({ session, onNetworkError }) : undefined;
const through = door ? { fetch: door.fetch } : {};

const services: Services = {
  session,
  client: createOperationsClient({ session, onNetworkError, ...through }),
  person: createPersonClient({ session, onNetworkError, ...through }),
  openStream: shareStreams((options) => openEventStream({ ...options, ...through, auth: session })),
  ...(door ? { door } : {}),
};

captureInstallPrompt();
applyTheme(savedTheme());
// `vite dev` serves no worker. Nor has a page for several companies one: it would answer for another company (s51).
if (import.meta.env.PROD && !atDoor()) registerServiceWorker(base);

const root = document.getElementById('root');
// Where several companies share the address, no page counts as the computer itself: everybody signs in (D254).
const here = !atDoor() && onThisComputer(window.location.hostname);
const token = session.token();
if (import.meta.env.PROD && here && token !== null) await completeHere(token);
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App services={services} base={base} reachability={reachability} thisComputer={here} />
    </StrictMode>,
  );
}
