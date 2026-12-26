// What a new operator meets first (PANT-3424): Home says what is left before going live, and Settings starts with
// answering and the connections in plain words, with the full list by technical name closed below them.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { ANSWERING } from '../../src/app/connections';
import { NextSteps } from '../../src/screens/NextSteps';
import { PHONE_PATH, Settings } from '../../src/screens/Settings';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

const row = (capability: string, adapter: string | null, main: boolean, label: string) => ({
  capability,
  adapter,
  adapter_label: adapter === null ? null : `${label} in use`,
  settings: 'wizard',
  label,
  about: `About ${label}`,
  main,
});

function client(options: { booking: string | null; answering: boolean; calls: number; mayRespond?: boolean }) {
  return createFakeClient({
    'settings.show': () => ({
      receptionist: SLUG,
      revision: 1,
      answering: options.answering,
      knowledge_entries: [],
      settings: [{ setting: ANSWERING, value: options.mayRespond ?? options.answering }],
      adapters: [
        row('channel', null, true, 'Phone line'),
        row('booking', options.booking, true, 'Booking calendar'),
        row('embedding', null, false, 'Search by meaning'),
      ],
    }),
    'settings.install.show': () => ({}),
    'settings.answering': () => ({
      kind: 'pending_approval' as const,
      approval: { id: 'ap_answering', summary: 'Switch answering on', expires_at: '2026-12-25T00:00:00Z' },
      untrusted: {},
    }),
    'calls.list': () => ({ calls: Array.from({ length: options.calls }, (_, i) => ({ id: `c${i}` })) }),
  } as never);
}

beforeEach(() => window.localStorage.clear());

describe('Get it ready, on Home', () => {
  it('counts what is done, leads to the next step, and stays away once hidden', async () => {
    const user = userEvent.setup();
    const { client: fake } = client({ booking: 'booking.google', answering: false, calls: 1 });
    const view = renderScreen(<NextSteps slug={SLUG} />, { services: fakeServices({ client: fake }) });
    expect(await screen.findByText('2 of 4 done')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Give it a phone line/ }).getAttribute('href')).toBe(PHONE_PATH);
    expect(screen.queryByRole('link', { name: /Talk to it/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Hide this list' }));
    expect(screen.queryByText('Get it ready')).toBeNull();
    view.unmount();
    renderScreen(<NextSteps slug={SLUG} />, { services: fakeServices({ client: fake }) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Get it ready')).toBeNull();
  });
});

describe('the front of Settings', () => {
  it('says it answers nobody yet, asks for every switch in one go and approves it on the page (PANT-3553)', async () => {
    const user = userEvent.setup();
    // Made by an older version: may_respond is on, the level and the answer rules are not, so nobody is answered.
    const { client: fake, calls } = client({ booking: null, answering: false, mayRespond: true, calls: 0 });
    renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client: fake }), path: '/settings' },
    );
    const answering = await screen.findByRole('region', { name: 'Answering' });
    expect(within(answering).getByText(/Off\. It answers nobody but you/)).toBeTruthy();
    await user.click(within(answering).getByRole('button', { name: 'Switch answering on' }));
    await waitFor(() =>
      expect(calls.find((call) => call.name === 'settings.answering')?.input).toEqual({ slug: SLUG, state: 'on' }),
    );
    expect(calls.some((call) => call.name === 'settings.set')).toBe(false);
    expect(await within(answering).findByRole('button', { name: /Approve/ })).toBeTruthy();
  });

  it('lists the connections in plain words, the less used ones and every raw setting closed', async () => {
    const { client: fake } = client({ booking: 'booking.google', answering: true, calls: 0 });
    const { container } = renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client: fake }), path: '/settings' },
    );
    const list = await screen.findByRole('region', { name: 'Connections' });
    expect(within(list).getByRole('link', { name: /Connect.*Phone line/ })).toBeTruthy();
    expect(within(list).getByText('Booking calendar in use')).toBeTruthy();
    const more = within(list).getByText('Search by meaning').closest('details');
    expect(more?.open).toBe(false);
    expect((container.querySelector('.every-setting') as HTMLDetailsElement).open).toBe(false);
    expect(within(screen.getByRole('region', { name: 'Answering' })).getByText(/^On\./)).toBeTruthy();
  });
});
