// Test rig for `calendar.calendly` adapter tests.
import { Secret } from '@cardea/conversation';
import {
  type CalendlyReaderOptions,
  createCalendlyReader,
} from '../../../src/adapters/calendar/calendly/index.js';
import type { FakeCalendly } from '../../support/fake-calendly-calendar.js';

export { failure, signal, WINDOW } from './caldav-rig.js';

export const calendlyReader = (calendly: FakeCalendly, over: Partial<CalendlyReaderOptions> = {}) =>
  createCalendlyReader({
    token: async () => Secret.of(calendly.token),
    fetchImpl: calendly.fetchImpl,
    ...over,
  });
