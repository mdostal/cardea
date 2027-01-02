// PANT-3648: what is left to set up is on Home's first screen. With nothing waiting, "Waiting for you" is one line
// ("Nothing waits for you") with no picture; with something waiting it stays the first card as it was. While "Get it
// ready" shows, it comes right after "Waiting for you" and the separate "No phone number yet" card is left out, since
// "Give it a phone line" is a step of the list. Once the list is hidden or done, the card is back as before.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWERING } from '../../src/app/connections';
import { LINES_REFRESH_MS } from '../../src/screens/PhoneNumbers';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { callRow, done, ENDED } from '../support/records';
import { fakePhoneLine, fakeServices, renderApp } from '../support/render';

interface Setup {
  /** Every step of "Get it ready" is done. */
  ready?: boolean;
  /** The install has a phone number. */
  number?: boolean;
  /** An approval waits. */
  waiting?: boolean;
}

function services({ ready = false, number = false, waiting = false }: Setup = {}) {
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'settings.show': () => ({
      receptionist: 'front-desk',
      revision: 1,
      knowledge_entries: ready ? [{ id: 'k-1' }] : [],
      settings: [{ setting: ANSWERING, value: ready }],
      adapters: ready ? [{ capability: 'booking', adapter: 'calcom' }] : [],
    }),
    'calls.list': () => done({ calls: ready ? [callRow(1, ENDED, 5)] : [] }, {}),
    'numbers.list': () => ({ numbers: number ? [{ number: '+13125550100' }] : [] }),
    'approvals.list': () => ({
      approvals: waiting
        ? [{ id: 'apr-0001', summary: 'Raise front-desk', surface: 'api', expires_at: '2999-01-01T00:00:00Z' }]
        : [],
    }),
    'replies.list': () => ({ replies: [] }),
    'messages.list': () => ({ messages: [] }),
    'booking.list': () => done({ bookings: [] }, {}),
    'meetings.list': () => done({ meetings: [] }, {}),
  } as unknown as Handlers);
  return fakeServices({
    client,
    person: { phoneLine: async () => fakePhoneLine(ready ? { ready: true, connected: true } : {}) },
  });
}

beforeEach(() => window.localStorage.clear());

/** The cards of Home's first column, in order, by their name. */
function firstColumn(): string[] {
  const column = document.querySelector('.home-columns > div') as HTMLElement;
  return [...column.querySelectorAll(':scope > section')].map(
    (card) =>
      card.getAttribute('aria-label') ??
      document.getElementById(card.getAttribute('aria-labelledby') ?? '')?.textContent ??
      '',
  );
}

const phoneCard = () => screen.queryByRole('heading', { name: 'No phone number yet' });

/** Lets every list Home reads answer before asserting that a card is not there. */
async function settled(calls: () => void) {
  await waitFor(calls);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('PANT-3648 "Waiting for you"', () => {
  it('with nothing waiting, is one line with no picture', async () => {
    renderApp({ path: '/home', services: services() });
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    await within(waiting).findByRole('heading', { level: 2, name: 'Nothing waits for you' });
    expect(waiting.querySelector('svg, img, .empty')).toBeNull();
    expect(within(waiting).queryByRole('heading', { name: 'Waiting for you' })).toBeNull();
  });

  it('with something waiting, keeps its title and stays the first card, above "Get it ready"', async () => {
    renderApp({ path: '/home', services: services({ waiting: true }) });
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    await waitFor(() => expect(waiting.querySelector('[data-approval-id="apr-0001"]')).toBeTruthy());
    expect(within(waiting).getByRole('heading', { level: 2, name: 'Waiting for you' })).toBeTruthy();
    expect(within(waiting).queryByText('Nothing waits for you')).toBeNull();
    await screen.findByRole('region', { name: 'Get it ready' });
    expect(firstColumn().slice(0, 2)).toEqual(['Waiting for you', 'Get it ready']);
  });
});

describe('PANT-3648 "Get it ready" and "No phone number yet"', () => {
  it('list shown, no number: the list comes right after what waits, and the phone card is left out', async () => {
    renderApp({ path: '/home', services: services() });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    expect(within(steps).getByText('Give it a phone line')).toBeTruthy();
    await settled(() => expect(firstColumn()[0]).toBe('Waiting for you'));
    expect(firstColumn().slice(0, 2)).toEqual(['Waiting for you', 'Get it ready']);
    expect(phoneCard()).toBeNull();
  });

  it('list shown, with a number: the list comes right after what waits, and there is no phone card', async () => {
    renderApp({ path: '/home', services: services({ number: true }) });
    await screen.findByRole('region', { name: 'Get it ready' });
    await settled(() => expect(firstColumn()[0]).toBe('Waiting for you'));
    expect(firstColumn().slice(0, 2)).toEqual(['Waiting for you', 'Get it ready']);
    expect(phoneCard()).toBeNull();
  });

  it('list hidden, no number: the phone card is back, right after what waits', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/home', services: services() });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    await user.click(within(steps).getByRole('button', { name: 'Hide this list' }));
    await screen.findByRole('heading', { name: 'No phone number yet' });
    expect(screen.queryByRole('region', { name: 'Get it ready' })).toBeNull();
    expect(firstColumn().slice(0, 2)).toEqual(['Waiting for you', 'No phone number yet']);
  });

  it('list hidden, with a number: no phone card and no list', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/home', services: services({ number: true }) });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    await user.click(within(steps).getByRole('button', { name: 'Hide this list' }));
    await settled(() => expect(screen.queryByRole('region', { name: 'Get it ready' })).toBeNull());
    expect(phoneCard()).toBeNull();
  });

  it('list done, no number: the phone card shows as before', async () => {
    renderApp({ path: '/home', services: services({ ready: true }) });
    await screen.findByRole('heading', { level: 1, name: /is answering/ });
    await screen.findByRole('heading', { name: 'No phone number yet' });
    expect(screen.queryByRole('region', { name: 'Get it ready' })).toBeNull();
    expect(firstColumn().slice(0, 2)).toEqual(['Waiting for you', 'No phone number yet']);
  });

  it('list done, with a number: neither the list nor the phone card', async () => {
    renderApp({ path: '/home', services: services({ ready: true, number: true }) });
    await screen.findByRole('heading', { level: 1, name: /is answering/ });
    await settled(() => expect(screen.getByRole('region', { name: 'Waiting for you' })).toBeTruthy());
    expect(screen.queryByRole('region', { name: 'Get it ready' })).toBeNull();
    expect(phoneCard()).toBeNull();
  });
});

it('says that calls to a number do not arrive, and stops saying it once they do (PANT-3652)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setInterval', 'clearInterval'] });
  try {
    let down = true;
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'numbers.list': () => ({
        numbers: [
          {
            number: '+13125550100',
            state: down ? 'problem' : 'live',
            problem: down ? 'The address calls come in at does not answer.' : null,
          },
          { number: '+13125550101', state: 'live', problem: null },
        ],
      }),
    } as unknown as Handlers);
    renderApp({ path: '/home', services: fakeServices({ client }) });
    const said = await screen.findByText(/do not arrive/);
    expect(said.textContent).toContain(
      'Calls to +13125550100 do not arrive. The address calls come in at does not answer.',
    );
    expect(within(said).getByRole('link', { name: 'See the number' }).getAttribute('href')).toContain('/numbers');
    down = false;
    vi.advanceTimersByTime(LINES_REFRESH_MS);
    await waitFor(() => expect(screen.queryByText(/do not arrive/)).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});
