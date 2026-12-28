// PANT-3603, PANT-3606: a person adds a phone from the Devices page, with no terminal.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { NewDevice } from '../../src/api/person';
import { Devices } from '../../src/screens/Devices';
import { USE_TAILSCALE } from '../../src/screens/PrivateAddress';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, ok, pending } from '../support/wizard';

async function added(answer: NewDevice) {
  const user = userEvent.setup();
  const { client } = createFakeClient({ 'ui.sessions.list': () => ({ sessions: [] }) });
  renderScreen(<Devices />, {
    services: fakeServices({ client, person: { addDevice: async () => answer } }),
    path: '/devices',
  });
  await user.click(await screen.findByRole('button', { name: 'Add a device' }));
  return user;
}

it('shows the address, its QR code and the code, and forgets the code on Close', async () => {
  const address = 'https://cardea-host.example.test/ui/';
  const user = await added({ state: 'ready', code: 'ABCD-EFGH', minutes: 30, address, qr: ['101', '010', '101'] });
  expect((await screen.findByText('ABCD-EFGH')).tagName).toBe('STRONG');
  expect(screen.getByText(address)).toBeTruthy();
  expect(screen.getByRole('img', { name: `QR code of ${address}` })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('ABCD-EFGH')).toBeNull();
  expect(screen.getByRole('button', { name: 'Add a device' })).toBeTruthy();
});

it('sets up the private address in place, then shows the code', async () => {
  const user = userEvent.setup();
  const address = 'https://desk.home.example/ui/';
  let set = false;
  const { client, seen } = clientOver({
    'ui.sessions.list': () => ok({ sessions: [] }),
    'operator_address.set': () => pending('ap-0009'),
  });
  renderScreen(<Devices />, {
    services: fakeServices({
      client,
      person: {
        addDevice: async () =>
          set ? { state: 'ready', code: 'ABCD-EFGH', minutes: 30, address, qr: ['1'] } : { state: 'no_address' },
        approve: async () => {
          set = true;
          return { data: {}, untrusted: {} };
        },
      },
    }),
    path: '/devices',
  });
  await user.click(await screen.findByRole('button', { name: 'Add a device' }));
  await user.click(await screen.findByRole('button', { name: USE_TAILSCALE }));
  await user.click(await screen.findByRole('button', { name: /^Approve/ }));
  expect(await screen.findByText('ABCD-EFGH')).toBeTruthy();
  expect(seen.find((one) => one.name === 'operator_address.set')?.body).toEqual({ provider: 'tailscale' });
});

it('sends a browser on another device to the computer Cardea runs on', async () => {
  await added({ state: 'elsewhere' });
  expect(await screen.findByText(/in the browser on the computer that runs Cardea/)).toBeTruthy();
});
