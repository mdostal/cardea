// Renders the live panel alone with fake services and a fixed receptionist, and pushes events into
// its stream as the server would.
import { act, render, screen, within } from '@testing-library/react';
import type { StreamEvent } from '../../src/api/events';
import { type Selection, SelectionProvider, ServicesProvider } from '../../src/app/services';
import type { Clock } from '../../src/live/LiveHeader';
import { LivePanel } from '../../src/screens/LivePanel';
import { type FakeServices, fakeServices } from './render';

export const LIVE_SLUG = 'front-desk';
const selection: Selection = { slug: LIVE_SLUG, select: () => {} };

export function renderPanel(options: { services?: FakeServices; now?: Clock } = {}) {
  const services = options.services ?? fakeServices();
  const result = render(
    <ServicesProvider services={services}>
      <SelectionProvider selection={selection}>
        <LivePanel now={options.now} />
      </SelectionProvider>
    </ServicesProvider>,
  );
  return { services, ...result };
}

/** Delivers events through the fake stream, one at a time, as the server sends them. */
export function push(services: FakeServices, events: readonly StreamEvent[]) {
  act(() => {
    for (const event of events) services.stream.push(event);
  });
}

export function transcript(): HTMLElement {
  return screen.getByRole('log', { name: 'Transcript' });
}

/** Each transcript line's text, in screen order. */
export function lineTexts(): string[] {
  return within(transcript())
    .queryAllByRole('listitem')
    .map((li) => li.textContent ?? '');
}

export function lineSeqs(): number[] {
  return within(transcript())
    .queryAllByRole('listitem')
    .map((li) => Number(li.dataset.seq));
}
