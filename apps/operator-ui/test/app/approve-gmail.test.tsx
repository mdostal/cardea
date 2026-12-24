// PANT-3413 (D110): connecting Gmail is approved in the browser. The person types the client id and secret with the
// approval and is sent to Google's consent page in this browser; away from http://127.0.0.1 the page says in plain
// words what to register first and offers the terminal command as the other way.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WaitingChange } from '../../src/api/person';
import { ApproveHere } from '../../src/app/ApproveHere';
import { fakeServices, renderWithServices } from '../support/render';

const ID = 'approval-gmail-connect-0001';
const CONSENT = 'https://accounts.google.com/o/oauth2/v2/auth?state=invented-state';

function gmail(ready: boolean): WaitingChange {
  return {
    summary: 'Connect Gmail to studio.',
    details: [],
    terminal_only: false,
    keys: [
      { name: 'GMAIL_CLIENT_ID', label: 'Google client id', required: true, about: 'The client id.' },
      { name: 'CLIENT_SECRET', label: 'Google client secret', required: true, about: 'The client secret.' },
    ],
    google_consent: ready
      ? {
          redirect_uri: 'http://127.0.0.1:4100/api/v1/ui/google/return',
          ready: true,
          register: null,
          terminal: `cardea approve ${ID}`,
          purpose: 'Approving sends you to Google, where you allow Cardea to read mail and compose drafts.',
        }
      : {
          redirect_uri: 'https://cardea.example.test/api/v1/ui/google/return',
          ready: false,
          register: 'Add https://cardea.example.test/api/v1/ui/google/return under Authorised redirect URIs.',
          terminal: `cardea approve ${ID}`,
          purpose: 'Approving sends you to Google, where you allow Cardea to read mail and compose drafts.',
        },
  };
}

it('takes the client id and secret, then goes to Google in this browser', async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  const went: string[] = [];
  renderWithServices(
    <ApproveHere id={ID} goTo={(url) => went.push(url)} />,
    fakeServices({
      person: {
        look: async () => gmail(true),
        approve: async (_id, keys, options) => {
          sent.push({ keys, options });
          return { consent_url: CONSENT };
        },
      },
    }),
  );
  await user.type(await screen.findByLabelText('Google client id'), 'invented.apps.googleusercontent.com');
  await user.type(screen.getByLabelText('Google client secret'), 'invented-client-secret');
  expect(screen.queryByText(/Authorised redirect URIs/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Approve and go to Google' }));
  expect(went).toEqual([CONSENT]);
  expect(sent).toEqual([
    {
      keys: { GMAIL_CLIENT_ID: 'invented.apps.googleusercontent.com', CLIENT_SECRET: 'invented-client-secret' },
      options: undefined,
    },
  ]);
  // Nothing is applied until Google sends the person back.
  expect(screen.queryByText('Approved. It is in place now.')).toBeNull();
});

it('away from 127.0.0.1 says what to register, offers the terminal, and sends that it was registered', async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  renderWithServices(
    <ApproveHere id={ID} goTo={() => undefined} />,
    fakeServices({
      person: {
        look: async () => gmail(false),
        approve: async (_id, _keys, options) => {
          sent.push(options);
          return { consent_url: CONSENT };
        },
      },
    }),
  );
  expect(await screen.findByText(/Authorised redirect URIs/)).toBeTruthy();
  expect(screen.getByText(`cardea approve ${ID}`)).toBeTruthy();
  await user.type(screen.getByLabelText('Google client id'), 'invented.apps.googleusercontent.com');
  await user.type(screen.getByLabelText('Google client secret'), 'invented-client-secret');
  await user.click(screen.getByLabelText(/I added https:\/\/cardea\.example\.test/));
  await user.click(screen.getByRole('button', { name: 'Approve and go to Google' }));
  expect(sent).toEqual([{ registered: true }]);
});
