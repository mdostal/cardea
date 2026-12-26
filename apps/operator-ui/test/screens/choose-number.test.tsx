// PANT-3544: the page a number is chosen on. It opens near the company and says why, shows only the ways to look
// that the phone company has, goes on to more numbers and to places nearby, and buys each picked number in a step
// of its own. A number that is gone says so, and nothing is bought again by itself.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { PersonClient, PhoneAsk, PhoneNumbers } from '../../src/api/person';
import { LOOK_FOR_NUMBERS, Numbers, PICK_ANOTHER, SHOW_MORE } from '../../src/screens/ChooseNumber';
import { fakeOffer, fakePhoneLine, fakePhoneNumbers, fakeServices, renderWithServices } from '../support/render';

const ASKED: PhoneNumbers['asked'] = {
  country: 'US',
  area_code: null,
  town: null,
  region: null,
  contains: null,
  toll_free: false,
};
const FIRST = fakeOffer({ number: '+12175550100', written: '(217) 555-0100', place: 'Springfield, IL' });
const SECOND = fakeOffer({ number: '+12175550101', written: '(217) 555-0101', place: 'Springfield, IL' });

function shown(answer: (ask: PhoneAsk) => Partial<PhoneNumbers>, person: Partial<PersonClient> = {}) {
  const asks: PhoneAsk[] = [];
  const done: string[][] = [];
  const services = fakeServices({
    person: {
      phoneNumbers: async (_slug, ask) => {
        asks.push(ask);
        return fakePhoneNumbers(answer(ask));
      },
      ...person,
    },
  });
  const line = fakePhoneLine({ company: 'Example Phone', connected: true });
  renderWithServices(<Numbers slug="studio" line={line} onLine={(_line, numbers) => done.push(numbers)} />, services);
  return { asks, done, user: userEvent.setup() };
}
const list = () => screen.findByRole('list', { name: 'Numbers you can buy' });

it('opens near the company, says why, and takes another place, a word and toll free', async () => {
  const { asks, user } = shown((ask) =>
    Object.keys(ask).length === 0
      ? {
          asked: { ...ASKED, town: 'Springfield', region: 'IL' },
          near: { from: 'address', town: 'Springfield' },
          offers: [FIRST],
        }
      : { asked: { ...ASKED, ...ask, contains: ask.contains === undefined ? null : '43556' }, offers: [SECOND] },
  );
  expect(await screen.findByText(/Starts near your office in Springfield\./)).toBeTruthy();
  const town = screen.getByLabelText<HTMLInputElement>('Town');
  expect(town.value).toBe('Springfield');
  expect(screen.getByLabelText<HTMLInputElement>('State or province').value).toBe('IL');

  await user.clear(town);
  await user.type(town, 'Peoria');
  await user.type(screen.getByLabelText('Digits or a word in it'), 'HELLO');
  await user.click(screen.getByRole('button', { name: LOOK_FOR_NUMBERS }));
  expect(await screen.findByText('HELLO is 43556 on the phone keys.')).toBeTruthy();
  expect(screen.queryByText(/Starts near/)).toBeNull();

  await user.click(screen.getByRole('radio', { name: /^Toll free/ }));
  expect(screen.queryByLabelText('Town')).toBeNull();
  await user.click(screen.getByRole('button', { name: LOOK_FOR_NUMBERS }));
  await list();
  expect(asks).toEqual([
    {},
    { country: 'US', town: 'Peoria', region: 'IL', contains: 'HELLO' },
    { country: 'US', contains: 'HELLO', toll_free: true },
  ]);
});

it('shows only the ways to look that this phone company has', async () => {
  const none = { area_code: false, town: false, region: false, town_needs_region: false, toll_free: false };
  shown(() => ({ filters: { ...none, contains: true } }));
  await list();
  expect(screen.getByLabelText('Digits or a word in it')).toBeTruthy();
  for (const label of ['Area code', 'Town', 'State or province']) expect(screen.queryByLabelText(label)).toBeNull();
  expect(screen.queryByRole('radio')).toBeNull();
});

it('says what each number costs, does and demands', async () => {
  shown(() => ({
    offers: [
      fakeOffer({
        ...FIRST,
        price: { amount: '0.50000', currency: 'USD' },
        one_off: { amount: '1.12500', currency: 'USD' },
        texts: false,
        needs: 'address_in_town',
      }),
      { ...SECOND, price: null, texts: null },
    ],
  }));
  const [first, second] = within(await list()).getAllByRole('listitem');
  expect(first?.textContent).toContain('Springfield, IL, 0.50 USD a month, plus 1.125 USD once');
  expect(first?.textContent).toContain('Calls work, texts do not.');
  expect(first?.textContent).toContain('Needs an address in its town');
  expect(second?.textContent).toContain('price shown by the phone company');
  expect(second?.textContent).toContain('does not say if texts do');
});

it('adds the next page, and offers the places nearby when there is none', async () => {
  const { asks, user } = shown((ask) => {
    if (ask.area_code === '309') return { asked: { ...ASKED, area_code: '309' }, offers: [SECOND] };
    if (ask.area_code === '907')
      return {
        asked: { ...ASKED, area_code: '907' },
        offers: [],
        nearby: [{ area_code: '309', town: 'Peoria', region: 'IL' }],
      };
    return ask.more === undefined ? { asked: ASKED, offers: [FIRST], more: 'p2' } : { offers: [FIRST, SECOND] };
  });
  await user.click(await screen.findByRole('button', { name: SHOW_MORE }));
  await screen.findByText(SECOND.written);
  expect(within(await list()).getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: SHOW_MORE })).toBeNull();

  await user.type(screen.getByLabelText('Area code'), '907');
  await user.click(screen.getByRole('button', { name: LOOK_FOR_NUMBERS }));
  expect(await screen.findByText(/has none there now/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '309 · Peoria, IL' }));
  await list();
  expect(asks.at(-1)).toEqual({ country: 'US', area_code: '309' });
});

it('buys two picked numbers one after the other, each after its own confirmation', async () => {
  const bought: string[] = [];
  const { done, user } = shown(() => ({ offers: [FIRST, SECOND] }), {
    buyPhoneNumber: async (_slug, number) => {
      bought.push(number);
      return fakePhoneLine({ number, connected: true });
    },
  });
  await user.click(await screen.findByRole('button', { name: `Choose ${FIRST.written}` }));
  await user.click(screen.getByRole('button', { name: PICK_ANOTHER }));
  await user.click(screen.getByRole('button', { name: `Choose ${SECOND.written}` }));
  expect(screen.getByText('Number 1 of 2. Each one is bought on its own.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: `Buy ${FIRST.written}` }));
  const heading = await screen.findByRole('heading', { name: `Buy ${SECOND.written}?` });
  expect(document.activeElement).toBe(heading);
  expect(bought).toEqual([FIRST.number]);
  expect(done).toEqual([]);
  await user.click(screen.getByRole('button', { name: `Buy ${SECOND.written}` }));
  await screen.findByText(`Yours now: ${FIRST.written}, ${SECOND.written}.`);
  expect(bought).toEqual([FIRST.number, SECOND.number]);
  expect(done).toEqual([[FIRST.number, SECOND.number]]);
});

it('says when a number is gone, shows the list again and buys nothing by itself', async () => {
  let tries = 0;
  const { done, user } = shown(() => ({ offers: tries === 0 ? [FIRST, SECOND] : [SECOND] }), {
    buyPhoneNumber: async () => {
      tries += 1;
      throw new OperationError('gone', 'Somebody else took that number. Nothing was charged.', 410);
    },
  });
  await user.click(await screen.findByRole('button', { name: `Choose ${FIRST.written}` }));
  await user.click(screen.getByRole('button', { name: `Buy ${FIRST.written}` }));
  expect(await screen.findByText(/took that number\. Nothing was charged\./)).toBeTruthy();
  const rows = within(await list()).getAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining(SECOND.written)]);
  expect(tries).toBe(1);
  expect(done).toEqual([]);
});
