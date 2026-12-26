// Renders screens and the whole app with fake services: a fake operations client, a fake event
// stream, a memory session and an in-memory location. No network and no browser.
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { memoryLocation } from 'wouter/memory-location';
import type { OperationsClient } from '../../src/api/client';
import type { PersonClient, PhoneLine, PhoneNumbers, PhoneOffer } from '../../src/api/person';
import { createMemorySession, type Session } from '../../src/api/session';
import { App } from '../../src/app/App';
import { type Services, ServicesProvider } from '../../src/app/services';
import { createFakeClient, defaultHandlers } from './fake-client';
import { createFakeOpenStream, type FakeOpenStream } from './fake-stream';
import { mockViewport } from './viewport';

export interface FakeServices extends Services {
  stream: FakeOpenStream;
}

export function fakeOffer(over: Partial<PhoneOffer> = {}): PhoneOffer {
  return {
    number: '+14155550101',
    written: '(415) 555-0101',
    place: 'Example City, CA',
    price: { amount: '0.50', currency: 'USD' },
    one_off: null,
    calls: true,
    texts: true,
    needs: null,
    ...over,
  };
}

export function fakePhoneNumbers(over: Partial<PhoneNumbers> = {}): PhoneNumbers {
  return {
    account: 'Example Phone',
    trial: false,
    owned: [],
    offers: [fakeOffer()],
    prices_on_request: false,
    more: null,
    asked: { country: 'US', area_code: null, town: null, region: null, contains: null, toll_free: false },
    near: null,
    filters: { area_code: true, town: true, region: true, town_needs_region: false, contains: true, toll_free: true },
    nearby: [],
    ...over,
  };
}

/** A receptionist with no phone line yet; one invented company to connect. */
export function fakePhoneLine(over: Partial<PhoneLine> = {}): PhoneLine {
  return {
    inside: false,
    company: null,
    connected: false,
    number: null,
    ready: false,
    restart_needed: false,
    can_restart: true,
    problem: null,
    companies: [
      {
        id: 'example',
        title: 'Example Phone',
        about: 'An invented phone company.',
        cost: 'A number costs about $0.50 a month.',
        keys: [{ name: 'AUTH_TOKEN', label: 'Auth Token', required: true, about: 'The token of your account.' }],
      },
    ],
    ...over,
  };
}

/** Every waiting change can be decided here; the one model provider is invented. */
export function fakePerson(): PersonClient {
  return {
    look: async () => ({ summary: 'A change that waits', details: [], terminal_only: false }),
    approve: async () => ({ data: {}, untrusted: {} }),
    refuse: async () => {},
    approveAll: async (ids) => ({ approved: ids.length, results: ids.map((id) => ({ id, ok: true })) }),
    askAgain: async () => ({
      asked_again: true,
      id: 'apr-asked-again-0001',
      summary: 'A change that waits',
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    }),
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
    addDevice: async () => ({ state: 'no_address' }),
    startFlayrLink: async () => ({
      id: 'example-link-id-0000',
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://flayr.example/link',
      verification_uri_complete: 'https://flayr.example/link?code=ABCD-EFGH',
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
    flayrLinkState: async () => 'linked',
    giveFlayrKey: async () => ({ stored: true, characters: 7 }),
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
    removeSetupHelper: async () => ({ removed: true }),
    setupFollowUp: async () => ({ available: false }),
    phoneLine: async () => fakePhoneLine(),
    connectPhone: async () => fakePhoneLine({ company: 'Example Phone', connected: true }),
    phoneNumbers: async () => fakePhoneNumbers(),
    takePhoneNumber: async (_receptionist, number) => fakePhoneLine({ number, connected: true, restart_needed: true }),
    buyPhoneNumber: async (_receptionist, number) => fakePhoneLine({ number, connected: true, restart_needed: true }),
    answerPhoneNumber: async () => {},
    letPhoneNumberGo: async () => {},
    reconnectPhoneNumber: async () => {},
    restart: async () => true,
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
