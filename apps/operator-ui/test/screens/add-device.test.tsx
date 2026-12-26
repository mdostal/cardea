// PANT-3603: a person adds a phone from the Devices page, with no terminal.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { NewDevice } from '../../src/api/person';
import { Devices } from '../../src/screens/Devices';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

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

it('leads to the private address when only this computer can open Cardea', async () => {
  await added({ state: 'no_address' });
  const link = await screen.findByRole('link', { name: 'Set that up under Where it runs' });
  expect(link.getAttribute('href')).toContain('/settings/where');
});

it('sends a browser on another device to the computer Cardea runs on', async () => {
  await added({ state: 'elsewhere' });
  expect(await screen.findByText(/in the browser on the computer that runs Cardea/)).toBeTruthy();
});
