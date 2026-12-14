// A reader of the fake provider, as a receptionist has it after setup, for the adapter's own tests.
import { Secret } from '@cardea/conversation';
import {
  createGoogleReader,
  type GoogleReaderOptions,
  PRIMARY_CALENDAR,
} from '../../../src/adapters/calendar/google/index.js';
import { CLIENT_ID, type FakeGoogle } from '../../support/fake-google-calendar.js';

export { failure, signal, WINDOW } from './caldav-rig.js';

export const googleReader = (google: FakeGoogle, over: Partial<GoogleReaderOptions> = {}) =>
  createGoogleReader({
    settings: { clientId: CLIENT_ID, calendar: PRIMARY_CALENDAR },
    clientSecret: async () => Secret.of(google.clientSecret),
    refreshToken: async () => Secret.of(google.refreshToken),
    fetchImpl: google.fetchImpl,
    ...over,
  });

/** What was asked of each address since the last `resetCount`, in order. */
export const asked = (google: FakeGoogle): string[] =>
  google.server.requests.map(({ path }) => (path === '/token' ? 'token' : 'events'));
