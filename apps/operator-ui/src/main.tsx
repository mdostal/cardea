import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createOperationsClient } from './api/client';
import { openEventStream } from './api/events';
import { createMemorySession } from './api/session';
import { App } from './app/App';
import type { Services } from './app/services';
import { captureInstallPrompt } from './screens/InstallHint';
import './styles/tokens.css';
import './styles/base.css';

// Sign-in arrives with `ui-auth-session`. In `vite dev` the proxy supplies the real bearer, so the
// session holds a stand-in that the proxy replaces; a production build starts signed out.
const session = createMemorySession(import.meta.env.DEV ? 'dev-proxy' : null);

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
      <App services={services} />
    </StrictMode>,
  );
}
