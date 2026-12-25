// PANT-3453: a phone number, start to end, on one page: the company and its keys, a number with its price, the
// purchase confirmed in its own step, the restart. Nothing is bought by looking or choosing.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import { CONNECT_PHONE, LOOK_FOR_NUMBERS, PhoneLine, RESTART_NOW } from '../../src/screens/PhoneLine';
import { fakePhoneLine, fakeServices, renderApp, renderWithServices } from '../support/render';

const NUMBER = '+14155550101';

it('goes from the company to a number to the restart, and buys only on Buy', async () => {
  const user = userEvent.setup();
  const did: string[] = [];
  let line = fakePhoneLine();
  const services = fakeServices({
    person: {
      phoneLine: async () => line,
      connectPhone: async (_slug, company, keys) => {
        did.push(`connect ${company} ${Object.keys(keys).join(',')}`);
        if (keys.AUTH_TOKEN === 'invented-wrong') {
          throw new OperationError('invalid_input', 'Example Phone did not accept that. Copy it again.', 400);
        }
        line = fakePhoneLine({ company: 'Example Phone', connected: true });
        return line;
      },
      buyPhoneNumber: async (_slug, number) => {
        did.push(`buy ${number}`);
        line = fakePhoneLine({ company: 'Example Phone', connected: true, number, restart_needed: true });
        return line;
      },
      restart: async () => {
        did.push('restart');
        line = fakePhoneLine({ number: NUMBER, connected: true, ready: true });
        return true;
      },
    },
  });
  renderWithServices(<PhoneLine slug="studio" />, services);
  const box = await screen.findByLabelText('Auth Token');
  await user.type(box, 'invented-wrong');
  await user.click(screen.getByRole('button', { name: CONNECT_PHONE }));
  expect(await screen.findByText('Example Phone did not accept that. Copy it again.')).toBeTruthy();
  expect((box as HTMLInputElement).value).toBe('');
  await user.type(box, 'invented-good{Enter}');

  await user.click(await screen.findByRole('button', { name: LOOK_FOR_NUMBERS }));
  const list = await screen.findByRole('list', { name: 'Numbers you can buy' });
  expect(list.textContent).toContain('0.50 USD a month');
  await user.click(screen.getByRole('button', { name: `Choose ${NUMBER}` }));
  expect(did.filter((one) => one.startsWith('buy'))).toEqual([]);
  const confirm = screen.getByRole('region', { name: 'Confirm the purchase' });
  expect(confirm.textContent).toContain('Example Phone charges 0.50 USD a month');
  await user.click(screen.getByRole('button', { name: 'Not this one' }));
  await user.click(screen.getByRole('button', { name: `Choose ${NUMBER}` }));
  await user.click(screen.getByRole('button', { name: `Buy ${NUMBER}` }));

  await user.click(await screen.findByRole('button', { name: RESTART_NOW }));
  await waitFor(() => expect(screen.getByText(`${NUMBER} is connected.`)).toBeTruthy(), { timeout: 5_000 });
  expect(did).toEqual(['connect example AUTH_TOKEN', 'connect example AUTH_TOKEN', `buy ${NUMBER}`, 'restart']);
}, 15_000);

it('says how to restart by hand, retries a number that is not connected, and gives a team assistant none', async () => {
  const user = userEvent.setup();
  const shown = (over: Parameters<typeof fakePhoneLine>[0], person = {}) =>
    renderWithServices(
      <PhoneLine slug="studio" />,
      fakeServices({ person: { phoneLine: async () => fakePhoneLine(over), ...person } }),
    );
  const hand = shown({ number: NUMBER, restart_needed: true, can_restart: false });
  expect(await screen.findByText(/start it again/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: RESTART_NOW })).toBeNull();
  hand.unmount();

  const used: string[] = [];
  const retry = shown(
    { number: NUMBER, connected: true, problem: 'The company did not answer.' },
    {
      takePhoneNumber: async (_slug: string, number: string) => {
        used.push(number);
        return fakePhoneLine({ number, connected: true, ready: true });
      },
    },
  );
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(`${NUMBER} is connected.`)).toBeTruthy();
  expect(used).toEqual([NUMBER]);
  retry.unmount();

  shown({ inside: true });
  expect(await screen.findByText(/for your team only/)).toBeTruthy();
});

it('is where Settings sends you for the phone', async () => {
  renderApp({ path: '/settings/phone' });
  expect(await screen.findByRole('heading', { name: 'Phone line' })).toBeTruthy();
});
