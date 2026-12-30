// Renders screens and the whole app with fake services: a fake operations client, a fake event
// stream, a memory session and an in-memory location. No network and no browser.
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { memoryLocation } from 'wouter/memory-location';
import type { OperationsClient } from '../../src/api/client';
import type {
  BookingAccountTried,
  BookingState,
  GoogleState,
  OperatorPhone,
  PersonClient,
  PhoneLine,
  PhoneNumbers,
  PhoneOffer,
} from '../../src/api/person';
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

/** The operator's own phone, with nothing confirmed yet (PANT-3665). */
export function fakeOperatorPhone(over: Partial<OperatorPhone> = {}): OperatorPhone {
  return {
    number: null,
    waiting: null,
    role: null,
    roles: ['studio'],
    agents: true,
    update_at: null,
    problem: null,
    last: null,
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
    unfinished: false,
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

export const GOOGLE_CLIENT_ID = '1234-example.apps.googleusercontent.com';

/** The install's Google with no client given yet, from 127.0.0.1. */
export function fakeGoogle(over: Partial<GoogleState> = {}): GoogleState {
  return {
    client: false,
    client_id: null,
    granted: false,
    may_change: true,
    redirect_uri: 'http://127.0.0.1:8752/api/v1/ui/google/return',
    ready: true,
    register: null,
    steps: [
      { text: 'Enable "Google Calendar API".', url: 'https://console.developers.google.com/apis/library' },
      { text: 'Publish the app so it says "In production".' },
      { text: 'Create client: "Desktop app".' },
      { text: 'Copy the client id and the client secret into the boxes below.' },
    ],
    problem: null,
    quick: 'No Google Cloud project? Cal.com is the quick way.',
    transcripts: { read: false, auto: false, steps: [{ text: 'Enable "Google Meet REST API".' }] },
    receptionists: [{ slug: 'studio', reading: false, booking: false, transcripts: false, transcripts_in_order: true }],
    untrusted: { account: null },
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
    approvePanel: async () => {},
    installs: async () => ({ shown: false }),
    addOrganisation: async () => {
      throw new Error('not in this test');
    },
    checkInstalls: async () => ({}),
    forgetInstall: async () => {
      throw new Error('not in this test');
    },
    startFlayrLink: async () => ({
      id: 'example-link-id-0000',
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://flayr.example/link',
      verification_uri_complete: 'https://flayr.example/link?code=ABCD-EFGH',
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
    flayrLinkState: async () => 'linked',
    giveFlayrKey: async () => ({ stored: true, characters: 7 }),
    google: async () => fakeGoogle(),
    giveGoogleClient: async () => fakeGoogle({ client: true, client_id: GOOGLE_CLIENT_ID, steps: [] }),
    connectGoogle: async () => ({ consent_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=example' }),
    removeGoogle: async () => ({ removed: [] }),
    askMeetRight: async () => ({ consent_url: 'https://accounts.google.com/example' }),
    removeMeetTranscripts: async () => ({ removed: [] }),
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
    booking: async () => fakeBooking(),
    tryBookingAccount: async (_receptionist, { provider }) => fakeTried({ provider }),
    sameBookingAccount: async () => fakeTried(),
    bookingTimes: async () => ['2030-01-07T15:00:00.000Z', '2030-01-07T16:00:00.000Z'],
    connectBooking: async (receptionist, _tried, { also }) => [receptionist, ...also],
    operatorPhone: async () => fakeOperatorPhone(),
    phoneLine: async () => fakePhoneLine(),
    connectPhone: async () => fakePhoneLine({ company: 'Example Phone', connected: true }),
    phoneNumbers: async () => fakePhoneNumbers(),
    takePhoneNumber: async (_receptionist, number) => fakePhoneLine({ number, connected: true, restart_needed: true }),
    buyPhoneNumber: async (_receptionist, number) => fakePhoneLine({ number, connected: true, restart_needed: true }),
    answerPhoneNumber: async () => {},
    letPhoneNumberGo: async () => {},
    lookUpNames: async () => {},
    reconnectPhoneNumber: async () => {},
    restart: async () => true,
  };
}

/** The calendar page's first answer: nothing connected, both accounts on offer. */
export function fakeBooking(more: Partial<BookingState> = {}): BookingState {
  const provider = (id: 'calcom' | 'calendly', title: string) => ({
    id,
    title,
    key: { name: 'API_KEY', label: `${title} key`, required: true, about: `Your ${title} key.` },
    steps: [{ text: `Make a key at ${title}`, url: 'https://booking.example/keys' }, { text: 'Paste it below' }],
    cost: null,
  });
  return {
    connected: null,
    providers: [provider('calcom', 'Cal.com'), provider('calendly', 'Calendly')],
    accounts: [],
    time_zone: 'Europe/Paris',
    ...more,
  };
}

export function fakeTried(more: Partial<BookingAccountTried> = {}): BookingAccountTried {
  return {
    tried: 'tried-account-0001',
    provider: 'calcom',
    time_zone: 'America/Chicago',
    untrusted: {
      events: [
        { id: '101', title: 'Intro call', minutes: 30, page: 'https://book.example.com/intro' },
        { id: '102', title: 'Deep dive', minutes: 60, page: null },
      ],
      hours: [{ days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], from: '09:00', to: '17:00' }],
    },
    ...more,
  };
}

export function fakeServices(
  overrides: {
    client?: OperationsClient;
    session?: Session;
    person?: Partial<PersonClient>;
    leave?: (url: string) => void;
  } = {},
): FakeServices {
  const stream = createFakeOpenStream();
  return {
    client: overrides.client ?? createFakeClient(defaultHandlers()).client,
    session: overrides.session ?? createMemorySession('test-token'),
    person: { ...fakePerson(), ...overrides.person },
    openStream: stream.openStream,
    stream,
    ...(overrides.leave ? { leave: overrides.leave } : {}),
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
