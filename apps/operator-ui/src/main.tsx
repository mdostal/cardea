import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createOperationsClient } from './api/client';
import { openEventStream } from './api/events';
import { createPersonClient } from './api/person';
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
  : createBrowserSession({ session: window.sessionStorage, local: window.localStorage });

/** The operator listener serves the app under `/ui/`; `vite dev` and the browser smoke serve it at `/`. */
const UI_BASE = '/ui';
const base = window.location.pathname === UI_BASE || window.location.pathname.startsWith(`${UI_BASE}/`) ? UI_BASE : '';

// The offline screen: shown while the install does not answer (S12.02). The app asks once at start
// (an installed app opens from the service worker even away from its network), and again whenever a
// call gets no answer at all.
const reachability = createReachability();
void reachability.check();

const services: Services = {
  session,
  client: createOperationsClient({ session, onNetworkError: () => void reachability.check() }),
  person: createPersonClient({ session, onNetworkError: () => void reachability.check() }),
  openStream: shareStreams((options) => openEventStream({ ...options, auth: session })),
};

captureInstallPrompt();
applyTheme(savedTheme());
// `vite dev` serves no worker.
if (import.meta.env.PROD) registerServiceWorker(base);

const root = document.getElementById('root');
const here = onThisComputer(window.location.hostname);
const token = session.token();
if (import.meta.env.PROD && here && token !== null) await completeHere(token);
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App services={services} base={base} reachability={reachability} thisComputer={here} />
    </StrictMode>,
  );
}
