// PANT-3661: Google Calendar by one sign-in for the whole install. The client is asked once with numbered steps and
// the exact return address to copy; then choosing Google goes straight to Google's page; the account is named; a
// return address Google may refuse is shown with what to change; removing is one button.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PersonClient } from '../../src/api/person';
import { ReceptionistsProvider } from '../../src/app/receptionists';
import { CONNECT_GOOGLE, GoogleConnect, REMOVE_GOOGLE } from '../../src/screens/GoogleConnect';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeGoogle, fakeServices, GOOGLE_CLIENT_ID } from '../support/render';
import { renderScreen } from '../support/screens';

const RETURN = 'https://cardea.example.test/api/v1/ui/google/return';
const CONSENT = 'https://accounts.google.com/o/oauth2/v2/auth?state=example';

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

const show = (person: Partial<PersonClient>, extra: { onDone?: (connected: string[]) => void } = {}) => {
  const goTo = vi.fn();
  const onQuick = vi.fn();
  renderScreen(
    <ReceptionistsProvider>
      <GoogleConnect slug="studio" onDone={extra.onDone ?? (() => {})} onQuick={onQuick} goTo={goTo} />
    </ReceptionistsProvider>,
    { services: fakeServices({ client: createFakeClient(receptionists('studio', 'annex')).client, person }) },
  );
  return { goTo, onQuick };
};

it('asks for the client once, in numbered steps, then goes straight to Google with nothing to type', async () => {
  const giveGoogleClient = vi.fn(async () =>
    fakeGoogle({
      client: true,
      client_id: GOOGLE_CLIENT_ID,
      steps: [],
      receptionists: [
        { slug: 'studio', reading: false, booking: false },
        { slug: 'annex', reading: false, booking: false },
      ],
    }),
  );
  const connectGoogle = vi.fn(async () => ({ consent_url: CONSENT }));
  const { goTo, onQuick } = show({ giveGoogleClient, connectGoogle });

  expect((await screen.findAllByRole('listitem')).length).toBe(4);
  fireEvent.click(screen.getByRole('button', { name: 'Use Cal.com' }));
  expect(onQuick).toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Client id'), { target: { value: GOOGLE_CLIENT_ID } });
  fireEvent.change(screen.getByLabelText(/Client secret/), { target: { value: 'invented-client-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save the client' }));
  await waitFor(() => expect(giveGoogleClient).toHaveBeenCalledWith(GOOGLE_CLIENT_ID, 'invented-client-secret'));

  fireEvent.click(await screen.findByRole('checkbox', { name: /annex/ }));
  fireEvent.click(screen.getByRole('button', { name: CONNECT_GOOGLE }));
  await waitFor(() => expect(goTo).toHaveBeenCalledWith(CONSENT));
  expect(connectGoogle).toHaveBeenCalledWith(['studio', 'annex'], false);
});

it('on another address shows the exact return address to copy, with a Web application client', async () => {
  show({
    google: async () =>
      fakeGoogle({
        redirect_uri: RETURN,
        ready: false,
        register: `Add ${RETURN} under Authorised redirect URIs.`,
        steps: [
          { text: 'Enable "Google Calendar API".' },
          { text: 'Publish the app so it says "In production".' },
          { text: `Create client: "Web application". Add exactly ${RETURN}.`, copy: RETURN },
          { text: 'Copy the client id and the client secret.' },
        ],
      }),
  });
  expect(await screen.findByText(RETURN, { selector: 'code' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
});

it('names the refused return address and sends registered once the person says it is listed', async () => {
  const connectGoogle = vi.fn(async () => ({ consent_url: CONSENT }));
  const { goTo } = show({
    connectGoogle,
    google: async () =>
      fakeGoogle({
        client: true,
        client_id: GOOGLE_CLIENT_ID,
        steps: [],
        redirect_uri: RETURN,
        ready: false,
        register: `Google sends you back only to an address your Google client lists. Add ${RETURN}.`,
        problem: 'Google did not send you back yet. If Google said redirect_uri_mismatch, add the address.',
      }),
  });
  expect(await screen.findByText(/redirect_uri_mismatch/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /I added/ }));
  fireEvent.click(screen.getByRole('button', { name: CONNECT_GOOGLE }));
  await waitFor(() => expect(goTo).toHaveBeenCalledWith(CONSENT));
  expect(connectGoogle).toHaveBeenCalledWith(['studio'], true);
});

it('once granted names the account, connects without Google again, and removes for all', async () => {
  const granted = fakeGoogle({
    client: true,
    client_id: GOOGLE_CLIENT_ID,
    granted: true,
    steps: [],
    receptionists: [{ slug: 'studio', reading: true, booking: true }],
    untrusted: { account: 'concierge@example.com' },
  });
  const removeGoogle = vi.fn(async () => ({ removed: ['studio'] }));
  const onDone = vi.fn();
  const { goTo } = show(
    {
      google: async () => granted,
      connectGoogle: async () => ({ connected: ['studio'], failed: [], untrusted: { account: null } }),
      removeGoogle,
    },
    { onDone },
  );
  expect(await screen.findByText(/Google account concierge@example\.com/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Use Google for these' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(['studio']));
  expect(goTo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: REMOVE_GOOGLE }));
  await waitFor(() => expect(removeGoogle).toHaveBeenCalled());
  expect(await screen.findByText(/given up and removed for studio/)).toBeTruthy();
});
