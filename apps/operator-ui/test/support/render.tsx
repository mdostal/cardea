// Renders screens and the whole app with fake services: a fake operations client, a fake event
// stream, a memory session and an in-memory location. No network and no browser.
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { memoryLocation } from 'wouter/memory-location';
import type { OperationsClient } from '../../src/api/client';
import { createMemorySession, type Session } from '../../src/api/session';
import { App } from '../../src/app/App';
import { type Services, ServicesProvider } from '../../src/app/services';
import { createFakeClient, defaultHandlers } from './fake-client';
import { createFakeOpenStream, type FakeOpenStream } from './fake-stream';
import { mockViewport } from './viewport';

export interface FakeServices extends Services {
  stream: FakeOpenStream;
}

export function fakeServices(overrides: { client?: OperationsClient; session?: Session } = {}): FakeServices {
  const stream = createFakeOpenStream();
  return {
    client: overrides.client ?? createFakeClient(defaultHandlers()).client,
    session: overrides.session ?? createMemorySession('test-token'),
    openStream: stream.openStream,
    stream,
  };
}

export function renderWithServices(ui: ReactElement, services: Services = fakeServices()) {
  return { services, ...render(<ServicesProvider services={services}>{ui}</ServicesProvider>) };
}

export function renderApp(options: { path?: string; width?: number; services?: Services } = {}) {
  if (options.width !== undefined) mockViewport(options.width);
  const services = options.services ?? fakeServices();
  const location = memoryLocation({ path: options.path ?? '/live', record: true });
  return { services, location, ...render(<App services={services} location={location.hook} />) };
}
