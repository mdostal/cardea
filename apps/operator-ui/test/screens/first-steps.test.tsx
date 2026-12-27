// What a new operator meets first (PANT-3424, order PANT-3534): Home says what is left before going live, and Settings starts with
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

function client(options: { booking: string | null; answering: boolean; calls: number; facts?: number }) {
  return createFakeClient({
    'settings.show': () => ({
      receptionist: SLUG,
      revision: 1,
      knowledge_entries: Array.from({ length: options.facts ?? 0 }, (_, i) => ({ id: `f${i}`, level: 'public' })),
      settings: [{ setting: ANSWERING, value: options.answering }],
      adapters: [
        row('channel', null, true, 'Phone line'),
        row('booking', options.booking, true, 'Booking calendar'),
        row('embedding', null, false, 'Search by meaning'),
      ],
    }),
    'settings.install.show': () => ({}),
    'settings.set': () => ({
      kind: 'pending_approval' as const,
      approval: { id: 'ap_answering', summary: 'Switch answering on', expires_at: '2026-12-25T00:00:00Z' },
      untrusted: {},
    }),
    'knowledge.facts.share': () => ({
      kind: 'pending_approval' as const,
      approval: { id: 'ap_facts', summary: 'Let it answer', expires_at: '2026-12-25T00:00:00Z' },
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
    // Talked and calendar done; teach, phone and answering left; "Customize it" is optional and not counted.
    expect(await screen.findByText('2 of 5 done')).toBeTruthy();
    expect(screen.getByText(/^Optional:/)).toBeTruthy();
    const teach = screen.getByText('Teach it', { selector: 'strong' }).closest('li') as HTMLElement;
    expect(teach.dataset.next).toBe('yes');
    expect(
      within(teach)
        .getByRole('link', { name: /Teach it/ })
        .getAttribute('href'),
    ).toBe('/knowledge');
    expect(screen.getByRole('link', { name: /Give it a phone line/ }).getAttribute('href')).toBe(PHONE_PATH);
    const order = [...document.querySelectorAll('.next-steps li strong')].map((node) => node.textContent);
    expect(order).toEqual(['Customize it', 'Teach it', 'Give it a phone line', 'Switch answering on']);
    // What is behind is one line, not a row each.
    expect(document.querySelector('.steps-behind')?.textContent).toContain('Talk to it');
    expect(screen.getByRole('progressbar', { name: 'Steps done' }).getAttribute('value')).toBe('2');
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
  it('says it answers nobody yet, asks for the switch and approves it on the page', async () => {
    const user = userEvent.setup();
    const { client: fake, calls } = client({ booking: null, answering: false, calls: 0 });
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
      expect(calls.find((call) => call.name === 'settings.set')?.input).toEqual({
        slug: SLUG,
        key: ANSWERING,
        value: 'true',
      }),
    );
    expect(await within(answering).findByRole('button', { name: /Approve/ })).toBeTruthy();
  });

  it('with facts to answer from, one approval turns on all that answering needs (PANT-3553)', async () => {
    const user = userEvent.setup();
    const { client: fake, calls } = client({ booking: null, answering: false, calls: 0, facts: 2 });
    renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client: fake }), path: '/settings' },
    );
    await user.click(await screen.findByRole('button', { name: 'Switch answering on' }));
    await waitFor(() =>
      expect(calls.find((call) => call.name === 'knowledge.facts.share')?.input).toEqual({
        slug: SLUG,
        list: 'shared',
        others: [],
        answering: true,
      }),
    );
    expect(calls.some((call) => call.name === 'settings.set')).toBe(false);
  });

  it('lists the connections in plain words, the less used ones closed', async () => {
    const { client: fake } = client({ booking: 'booking.google', answering: true, calls: 0 });
    renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client: fake }), path: '/settings/connections' },
    );
    const list = await screen.findByRole('region', { name: 'Connections' });
    expect(within(list).getByRole('link', { name: /Connect.*Phone line/ })).toBeTruthy();
    // Once in the picture of how it fits together, once in the list.
    expect(within(list).getAllByText('Booking calendar in use')).toHaveLength(2);
    expect(within(list).getByRole('heading', { name: 'How it fits together' })).toBeTruthy();
    const more = within(list).getByText('Search by meaning').closest('details');
    expect(more?.open).toBe(false);
  });
});
