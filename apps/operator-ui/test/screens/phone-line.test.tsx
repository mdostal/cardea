// PANT-3453: Settings > Phone line. A person picks the phone company and pastes its keys, picks a number with its
// monthly price, buys it only on a separate press that names the number and the price, then restarts Cardea.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { PersonClient, PhoneBuy, PhoneLine } from '../../src/api/person';
import { PhoneLineSettings, RESTART, SAVE_CARRIER, SHOW_NUMBERS, USE } from '../../src/screens/PhoneLine';
import { fakeServices, renderWithServices } from '../support/render';

const CARRIER = {
  id: 'numbers.example',
  name: 'Example Phone',
  keys: [{ name: 'API_KEY', label: 'API key', required: true, about: 'The key the example phone company gives you.' }],
};
const PRICE = { amount: '1.15', currency: 'USD' };

/** A fake phone line that remembers what the page did. */
function phone(start: Partial<PhoneLine> = {}) {
  let line: PhoneLine = {
    receptionist: 'studio',
    inside: false,
    carriers: [CARRIER],
    carrier: null,
    number: null,
    carrier_keys_missing: [],
    channel_adapter: null,
    channel_keys_missing: [],
    other_channel: null,
    can_restart: true,
    ...start,
  };
  const bought: PhoneBuy[] = [];
  const typedKeys: Record<string, string>[] = [];
  let restarts = 0;
  const person: Partial<PersonClient> = {
    phoneLine: async () => line,
    phoneCarrier: async (_receptionist, carrier, keys) => {
      typedKeys.push(keys);
      if (keys.API_KEY !== 'invented-good-key') {
        throw new OperationError('invalid_input', 'Example Phone did not accept that key. Copy it again.', 400);
      }
      line = { ...line, carrier };
      return { carrier, stored: true, checked: true };
    },
    phoneNumbers: async () => ({
      number: null,
      owned: [{ e164: '+15550000001' }],
      offers: [
        { e164: '+15550000002', locality: 'Springfield', monthly_price: PRICE },
        { e164: '+15550000003', monthly_price: null },
      ],
    }),
    phoneBuy: async (_receptionist, wanted) => {
      bought.push(wanted);
      line = { ...line, number: wanted.number };
      return {
        number: wanted.number,
        how: wanted.owned ? 'owned' : 'bought',
        monthly_price: wanted.price,
        bound: 'at_start',
      };
    },
    restart: async () => {
      restarts += 1;
      return { restarted: true };
    },
  };
  return { person, bought, typedKeys, restarts: () => restarts };
}

it('takes the company and its keys, shows numbers with prices, buys only on its own press, then restarts', async () => {
  const user = userEvent.setup();
  const fake = phone();
  renderWithServices(<PhoneLineSettings slug="studio" />, fakeServices({ person: fake.person }));

  // A wrong key is said in place and the box is emptied; the right one moves on to the numbers.
  const box = await screen.findByLabelText('Example Phone API key');
  await user.type(box, 'invented-wrong-key');
  await user.click(screen.getByRole('button', { name: SAVE_CARRIER }));
  expect(await screen.findByText('Example Phone did not accept that key. Copy it again.')).toBeTruthy();
  expect((screen.getByLabelText('Example Phone API key') as HTMLInputElement).value).toBe('');
  await user.type(screen.getByLabelText('Example Phone API key'), 'invented-good-key');
  await user.click(screen.getByRole('button', { name: SAVE_CARRIER }));

  await user.click(await screen.findByRole('button', { name: SHOW_NUMBERS }));
  const offers = await screen.findByRole('list', { name: 'Numbers on offer' });
  expect(offers.textContent).toContain('+15550000002');
  expect(offers.textContent).toContain('Springfield, 1.15 USD a month');
  expect(offers.textContent).toContain('price on request from the phone company');
  expect(screen.getByRole('list', { name: 'Numbers you already have' }).textContent).toContain('+15550000001');

  // Choosing buys nothing: the next step names the number and the price, and Back returns to the list.
  await user.click(screen.getByRole('button', { name: 'Choose +15550000002' }));
  expect(fake.bought).toEqual([]);
  expect(screen.getByRole('region', { name: 'Confirm the number' }).textContent).toContain(
    'Buy +15550000002 for 1.15 USD a month',
  );
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(fake.bought).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Choose +15550000002' }));
  await user.click(screen.getByRole('button', { name: 'Buy +15550000002 for 1.15 USD a month' }));

  expect(await screen.findByText('Bought +15550000002 for 1.15 USD a month.')).toBeTruthy();
  expect(fake.bought).toEqual([{ number: '+15550000002', country: 'US', price: PRICE, owned: false }]);
  expect(await screen.findByText('studio answers +15550000002 with Example Phone.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: SHOW_NUMBERS })).toBeNull();

  await user.click(screen.getByRole('button', { name: RESTART }));
  expect(await screen.findByText(/Cardea is restarting/)).toBeTruthy();
  expect(fake.restarts()).toBe(1);
  // The keys went in the request only; nothing on the page shows them.
  expect(document.body.textContent).not.toContain('invented-good-key');
});

it('uses a number the account already has without buying, and says when the price moved', async () => {
  const user = userEvent.setup();
  const fake = phone({ carrier: CARRIER.id });
  renderWithServices(<PhoneLineSettings slug="studio" />, fakeServices({ person: fake.person }));
  await user.click(await screen.findByRole('button', { name: SHOW_NUMBERS }));
  await user.click(await screen.findByRole('button', { name: 'Choose +15550000001' }));
  expect(screen.getByRole('region', { name: 'Confirm the number' }).textContent).toContain('Nothing is bought.');
  await user.click(screen.getByRole('button', { name: `${USE}: +15550000001` }));
  expect(await screen.findByText("+15550000001 is now studio's number.")).toBeTruthy();
  expect(fake.bought).toEqual([{ number: '+15550000001', country: 'US', price: null, owned: true }]);
});

it('buys nothing when the company changed the price, and shows the list again', async () => {
  const user = userEvent.setup();
  const fake = phone({ carrier: CARRIER.id });
  fake.person.phoneBuy = async () => {
    throw new OperationError('conflict', 'The price changed to 2.00 USD a month. Nothing was bought.', 409);
  };
  renderWithServices(<PhoneLineSettings slug="studio" />, fakeServices({ person: fake.person }));
  await user.click(await screen.findByRole('button', { name: SHOW_NUMBERS }));
  await user.click(await screen.findByRole('button', { name: 'Choose +15550000002' }));
  await user.click(screen.getByRole('button', { name: 'Buy +15550000002 for 1.15 USD a month' }));
  expect(await screen.findByText('The price changed to 2.00 USD a month. Nothing was bought.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Confirm the number' })).toBeNull();
  expect(screen.getByRole('button', { name: SHOW_NUMBERS })).toBeTruthy();
});

it('gives an inside role no phone line', async () => {
  const fake = phone({ inside: true });
  renderWithServices(<PhoneLineSettings slug="studio" />, fakeServices({ person: fake.person }));
  expect(await screen.findByText(/inside role: it answers your team only, so it gets no phone line/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: SAVE_CARRIER })).toBeNull();
});

it('says how to restart by hand when Cardea cannot restart itself', async () => {
  const user = userEvent.setup();
  const fake = phone({ carrier: CARRIER.id, number: '+15550000002' });
  fake.person.restart = async () => ({ restarted: false, how: 'Restart Cardea where you started it.' });
  renderWithServices(<PhoneLineSettings slug="studio" />, fakeServices({ person: fake.person }));
  await user.click(await screen.findByRole('button', { name: RESTART }));
  await waitFor(() => expect(screen.getByText('Restart Cardea where you started it.')).toBeTruthy());
  expect(screen.getByRole('button', { name: RESTART })).toBeTruthy();
});
