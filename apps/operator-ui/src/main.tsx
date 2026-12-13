import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createOperationsClient } from './api/client';
import { openEventStream } from './api/events';
import { createBrowserSession, createMemorySession, type Session } from './api/session';
import { App } from './app/App';
import type { Services } from './app/services';
import { captureInstallPrompt } from './screens/InstallHint';
import './styles/tokens.css';
import './styles/base.css';

// In `vite dev` the proxy supplies the real bearer, so the session holds a stand-in that the proxy
// replaces. A production build signs in with a pairing code from `cardea ui pair` and keeps the token
// in `sessionStorage`, or in `localStorage` when "stay signed in" was ticked.
const session: Session = import.meta.env.DEV
  ? createMemorySession('dev-proxy')
  : createBrowserSession({ session: window.sessionStorage, local: window.localStorage });

/** The operator listener serves the app under `/ui/`; `vite dev` and the browser smoke serve it at `/`. */
const UI_BASE = '/ui';
const base = window.location.pathname === UI_BASE || window.location.pathname.startsWith(`${UI_BASE}/`) ? UI_BASE : '';

const services: Services = {
  session,
  client: createOperationsClient({ session }),
  openStream: (options) => openEventStream({ ...options, auth: session }),
};

captureInstallPrompt();

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App services={services} base={base} />
    </StrictMode>,
  );
}
