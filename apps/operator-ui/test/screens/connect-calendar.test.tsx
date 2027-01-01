// PANT-3608: connecting the calendar people book on, in the page: Cal.com and Calendly come first, the key leaves in
// one request, what the account offers is shown before anything is stored, and names from the account are text.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PersonClient } from '../../src/api/person';
import { ReceptionistsProvider } from '../../src/app/receptionists';
import { ConnectCalendar, hoursInWords } from '../../src/screens/ConnectCalendar';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeBooking, fakeServices, fakeTried } from '../support/render';
import { renderScreen } from '../support/screens';

const show = (handlers: Handlers, person: Partial<PersonClient>) =>
  renderScreen(
    <ReceptionistsProvider>
      <ConnectCalendar slug="studio" />
    </ReceptionistsProvider>,
    {
      services: fakeServices({ client: createFakeClient(handlers).client, person }),
    },
  );
const receptionists = (...slugs: string[]): Handlers => ({
  'receptionist.list': () => ({
    kind: 'done',
    data: { receptionists: slugs.map((slug) => ({ slug })) } as never,
    untrusted: Object.fromEntries(
      slugs.map((slug, i) => [
        `receptionists[${i}].brand`,
        { text: slug, source: 'operator' as const, truncated: false },
      ]),
    ),
  }),
});

it('offers Cal.com and Calendly first, and connects the event chosen for this one and another', async () => {
  const tryBookingAccount = vi.fn(async () => fakeTried());
  const connectBooking = vi.fn(async () => ['studio', 'annex']);
  show(receptionists('studio', 'annex'), { tryBookingAccount, connectBooking });
  const choices = await screen.findAllByRole('radio');
  expect(choices.map((one) => one.closest('label')?.textContent)).toEqual([
    expect.stringMatching(/^Cal\.com/),
    expect.stringMatching(/^Calendly/),
    expect.stringMatching(/^Google Calendar/),
  ]);
  fireEvent.click(choices[0] as HTMLElement);
  fireEvent.change(await screen.findByLabelText(/Cal\.com key/), { target: { value: 'calcom-test-key-example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

  fireEvent.click(await screen.findByRole('radio', { name: /Intro call/ }));
  expect(tryBookingAccount).toHaveBeenCalledWith('studio', { provider: 'calcom', key: 'calcom-test-key-example' });
  expect(screen.getByText(/Mon to Fri 09:00 to 17:00/)).toBeTruthy();
  await waitFor(() => expect(screen.getAllByRole('listitem').length).toBe(2));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Use this for bookings' }));

  await screen.findByRole('heading', { name: 'Your calendar is connected' });
  expect(connectBooking).toHaveBeenCalledWith('studio', 'tried-account-0001', {
    event: '101',
    time_zone: 'America/Chicago',
    also: ['annex'],
  });
});

it('says why a key was refused, in place, and lets it be typed again', async () => {
  show(receptionists('studio'), {
    tryBookingAccount: async () => {
      throw new Error('no');
    },
  });
  fireEvent.click(await screen.findByRole('radio', { name: /^Calendly/ }));
  fireEvent.change(await screen.findByLabelText(/Calendly key/), { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  expect(screen.getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', false);
});

it('an account in use is offered again without its key', async () => {
  const sameBookingAccount = vi.fn(async () => fakeTried());
  show(receptionists('studio', 'annex'), {
    sameBookingAccount,
    booking: async () => fakeBooking({ accounts: [{ receptionist: 'annex', provider: 'calcom', title: 'Cal.com' }] }),
  });
  fireEvent.click(await screen.findByRole('button', { name: /Use the Cal\.com account of annex/ }));
  await screen.findByRole('heading', { name: 'What can callers book?' });
  expect(sameBookingAccount).toHaveBeenCalledWith('studio', 'annex');
});

it('writes hours as people say them', () => {
  expect(hoursInWords([{ days: ['Saturday'], from: '10:00', to: '12:00' }])).toEqual(['Sat 10:00 to 12:00']);
  expect(hoursInWords([{ days: ['Monday', 'Wednesday', 'Friday'], from: '9:00', to: '12:00' }])).toEqual([
    'Mon, Wed, Fri 9:00 to 12:00',
  ]);
});
