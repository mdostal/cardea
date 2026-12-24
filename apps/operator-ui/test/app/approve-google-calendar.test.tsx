// PANT-3414 (D110): choosing Google as the booking calendar is approved in the browser. The person types only the
// client secret; the permission to manage calendars comes from Google's consent page, not from a box on this page.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WaitingChange } from '../../src/api/person';
import { ApproveHere } from '../../src/app/ApproveHere';
import { fakeServices, renderWithServices } from '../support/render';

const ID = 'approval-booking-google-0001';
const CONSENT = 'https://accounts.google.com/o/oauth2/v2/auth?state=invented-state';
const PURPOSE =
  'Approving sends you to Google, where you sign in as the concierge account and allow Cardea to manage its calendars.';

const booking: WaitingChange = {
  summary: 'Reconfigure the booking capability of studio.',
  details: [],
  terminal_only: false,
  keys: [{ name: 'booking.google.CLIENT_SECRET', label: 'Client secret', required: true, about: 'The client secret.' }],
  google_consent: {
    redirect_uri: 'http://127.0.0.1:4100/api/v1/ui/google/return',
    ready: true,
    register: null,
    terminal: 'cardea settings wizard studio booking',
    purpose: PURPOSE,
  },
};

it('says what Google is asked for, takes the client secret, and goes to Google in this browser', async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const went: string[] = [];
  renderWithServices(
    <ApproveHere id={ID} goTo={(url) => went.push(url)} />,
    fakeServices({
      person: {
        look: async () => booking,
        approve: async (_id, keys) => {
          sent.push(keys);
          return { consent_url: CONSENT };
        },
      },
    }),
  );
  expect(await screen.findByText(/allow Cardea to manage its calendars/)).toBeTruthy();
  expect(screen.queryByText(/drafting mail|compose drafts/)).toBeNull();
  expect(screen.queryByLabelText(/Permission to manage calendars/)).toBeNull();
  await user.type(screen.getByLabelText('Client secret'), 'invented-client-secret');
  await user.click(screen.getByRole('button', { name: 'Approve and go to Google' }));
  expect(went).toEqual([CONSENT]);
  expect(sent).toEqual([{ 'booking.google.CLIENT_SECRET': 'invented-client-secret' }]);
});
