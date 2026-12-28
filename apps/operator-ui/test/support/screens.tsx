// Renders one screen with fake services, a fixed receptionist, the unread count and an in-memory
// location, so a test can follow a link and read where it went.
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { type Selection, SelectionProvider, ServicesProvider } from '../../src/app/services';
import { UnreadProvider } from '../../src/app/unread';
import { type FakeServices, fakeServices } from './render';

export const SLUG = 'front-desk';
const selection: Selection = { slug: SLUG, select: () => {} };

export function renderScreen(ui: ReactElement, options: { services?: FakeServices; path?: string } = {}) {
  const services = options.services ?? fakeServices();
  const location = memoryLocation({ path: options.path ?? '/', record: true });
  const result = render(
    <ServicesProvider services={services}>
      <SelectionProvider selection={selection}>
        <UnreadProvider>
          <Router hook={location.hook} searchHook={location.searchHook}>
            {ui}
          </Router>
        </UnreadProvider>
      </SelectionProvider>
    </ServicesProvider>,
  );
  return { services, location, ...result };
}
