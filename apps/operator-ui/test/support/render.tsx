// Renders screens and the whole app with fake services: a fake operations client, a fake event
// stream, a memory session and an in-memory location. No network and no browser.
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { memoryLocation } from 'wouter/memory-location';
import type { OperationsClient } from '../../src/api/client';
import type { PersonClient } from '../../src/api/person';
import { createMemorySession, type Session } from '../../src/api/session';
import { App } from '../../src/app/App';
import { type Services, ServicesProvider } from '../../src/app/services';
import { createFakeClient, defaultHandlers } from './fake-client';
import { createFakeOpenStream, type FakeOpenStream } from './fake-stream';
import { mockViewport } from './viewport';

export interface FakeServices extends Services {
  stream: FakeOpenStream;
}

/** Every waiting change can be decided here; the one model provider is invented. */
export function fakePerson(): PersonClient {
  return {
    look: async () => ({ summary: 'A change that waits', details: [], terminal_only: false }),
    approve: async () => ({ data: {}, untrusted: {} }),
    refuse: async () => {},
    providers: async () => [
      {
        adapter: 'llm.example',
        title: 'Example',
        recommended: true,
        fields: [{ name: 'model', label: 'Model', usual: 'example-1' }],
        keys: [{ name: 'API_KEY', label: 'API key', required: true }],
      },
    ],
    giveModel: async () => ({ answers: true }),
    startFlayrLink: async () => ({
      id: 'example-link-id-0000',
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://flayr.example/link',
      verification_uri_complete: 'https://flayr.example/link?code=ABCD-EFGH',
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
    flayrLinkState: async () => 'linked',
    adapterKeys: async (_receptionist, adapter) => ({
      adapter,
      title: 'Example carrier',
      keys: [
        {
          name: 'API_KEY',
          label: 'API key',
          required: true,
          about: 'The key the example carrier gives you.',
          link: 'https://carrier.example/keys',
        },
      ],
    }),
    giveKeys: async () => ({ stored: true, checked: true }),
    phoneLine: async (receptionist) => ({
      receptionist,
      inside: false,
      carriers: [],
      carrier: null,
      number: null,
      carrier_keys_missing: [],
      channel_adapter: null,
      channel_keys_missing: [],
      other_channel: null,
      can_restart: false,
    }),
    phoneCarrier: async (_receptionist, carrier) => ({ carrier, stored: true, checked: true }),
    phoneNumbers: async () => ({ number: null, owned: [], offers: [] }),
    phoneBuy: async (_receptionist, wanted) => ({
      number: wanted.number,
      how: wanted.owned ? 'owned' : 'bought',
      monthly_price: wanted.price,
      bound: 'at_start',
    }),
    restart: async () => ({ restarted: true }),
  };
}

export function fakeServices(
  overrides: { client?: OperationsClient; session?: Session; person?: Partial<PersonClient> } = {},
): FakeServices {
  const stream = createFakeOpenStream();
  return {
    client: overrides.client ?? createFakeClient(defaultHandlers()).client,
    session: overrides.session ?? createMemorySession('test-token'),
    person: { ...fakePerson(), ...overrides.person },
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
