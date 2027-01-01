// PANT-3738: the put-through page says who gets through and which phones ring, and every change waits for a yes.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { PUT_THROUGH_PATH, Settings } from '../src/screens/Settings';
import { fakeServices } from './support/render';
import { renderScreen, SLUG } from './support/screens';
import { clientOver, ok, pending } from './support/wizard';

const NUMBER = '+14155550123';
const phone = { id: 'support', own: false, masked: '…88', number: null, reachable: true };

function page(over: { targets?: (typeof phone)[]; own?: string | null; refused?: string } = {}) {
  const sent: [string, unknown][] = [];
  const targets = over.targets ?? [phone];
  const change = (name: string) => (input: unknown) => {
    sent.push([name, input]);
    if (over.refused) return { status: 409, body: { error: { code: 'refused', message: over.refused } } };
    return pending('ap-0009');
  };
  const { client } = clientOver({
    'settings.show': () =>
      ok({
        receptionist: SLUG,
        revision: 1,
        knowledge_entries: [],
        settings: [
          { setting: 'handover.through', value: 'urgent' },
          { setting: 'handover.ring_seconds', value: 25 },
          { setting: 'handover.unanswered', value: 'message' },
          { setting: 'house_rules.urgent_hours', value: '08:00-20:00' },
        ],
        adapters: [],
      }),
    'settings.install.show': () => ok({}),
    'settings.forward.list': () => ({
      status: 200,
      body: {
        data: { receptionist: SLUG, targets, own_phone: over.own === undefined ? '…23' : over.own },
        untrusted: Object.fromEntries(
          targets.map((_, i) => [`targets[${i}].label`, { source: 'operator', text: '<b>Support</b>' }]),
        ),
      },
    }),
    'settings.set': change('settings.set'),
    'settings.forward.set': change('settings.forward.set'),
  });
  renderScreen(
    <Route path="/settings/:page?/:capability?">
      <Settings />
    </Route>,
    { services: fakeServices({ client }), path: PUT_THROUGH_PATH },
  );
  return sent;
}

describe('the put-through page', () => {
  it('who gets through waits for approval', async () => {
    const sent = page();
    const part = await screen.findByRole('region', { name: 'Who gets through to you' });
    expect(part.textContent).toContain('Urgent hours now: 08:00-20:00.');
    expect(within(part).getByRole('radio', { name: /anything urgent/ })).toHaveProperty('checked', true);
    expect(within(part).queryByRole('button', { name: 'Ask for approval' })).toBeNull();
    await userEvent.click(within(part).getByRole('radio', { name: /anyone who fits/ }));
    await userEvent.click(within(part).getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() => expect(part.querySelector('[data-approval="ap-0009"]')).toBeTruthy());
    expect(sent).toEqual([['settings.set', { slug: SLUG, key: 'handover.through', value: 'fit' }]]);
  });

  it('puts your own phone first and keeps the others, without their numbers', async () => {
    const sent = page();
    const part = await screen.findByRole('region', { name: 'Phones that ring' });
    expect(await within(part).findByText('<b>Support</b>')).toBeTruthy();
    await userEvent.click(within(part).getByRole('button', { name: 'Use my phone, …23' }));
    await waitFor(() => expect(part.querySelector('[data-approval="ap-0009"]')).toBeTruthy());
    expect(sent).toEqual([['settings.forward.set', { slug: SLUG, targets: [{ own: true }, { id: 'support' }] }]]);
  });

  it('adds and removes a number', async () => {
    const sent = page({ own: null });
    const part = await screen.findByRole('region', { name: 'Phones that ring' });
    expect(within(part).queryByRole('button', { name: /^Use my phone/ })).toBeNull();
    await userEvent.click(within(part).getByText('Add another number'));
    await userEvent.type(within(part).getByLabelText(/What the assistant calls it/), 'the owner');
    await userEvent.type(within(part).getByLabelText(/The number, with/), '+1 (415) 555-0123');
    await userEvent.click(within(part).getByRole('button', { name: 'Add this number' }));
    await userEvent.click(within(part).getByRole('button', { name: 'Remove <b>Support</b>' }));
    await waitFor(() =>
      expect(sent.map(([, input]) => input)).toEqual([
        { slug: SLUG, targets: [{ id: 'support' }, { label: 'the owner', number: NUMBER }] },
        { slug: SLUG, targets: [] },
      ]),
    );
  });

  it('says why a number is refused', async () => {
    page({ refused: 'That number answers this receptionist.' });
    const part = await screen.findByRole('region', { name: 'Phones that ring' });
    await userEvent.click(within(part).getByRole('button', { name: 'Remove <b>Support</b>' }));
    expect(await within(part).findByText('That number answers this receptionist.')).toBeTruthy();
  });

  it('three phones are the most', async () => {
    page({ targets: ['a', 'b', 'c'].map((id) => ({ ...phone, id })) });
    const part = await screen.findByRole('region', { name: 'Phones that ring' });
    expect(within(part).queryByText('Add another number')).toBeNull();
    expect(within(part).queryByRole('button', { name: /^Use my phone/ })).toBeNull();
  });

  it('how long it rings and what happens then are chosen here', async () => {
    const sent = page();
    await userEvent.selectOptions(await screen.findByLabelText('Each phone rings for'), '20');
    await userEvent.click(screen.getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() =>
      expect(sent).toEqual([['settings.set', { slug: SLUG, key: 'handover.ring_seconds', value: '20' }]]),
    );
    expect(screen.getByRole('region', { name: 'When you decline or nobody answers' }).textContent).toContain(
      'offers a time or takes a message',
    );
  });
});
