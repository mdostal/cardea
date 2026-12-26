// PANT-3544: where a search for phone numbers starts, what it understands, and what it offers when a place has
// nothing. Plivo's own shop stands behind it, with the filters its API documents.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { areaCodesOf, nearestAreaCodes, regionOfNumber } from '../../src/phone/area-codes.js';
import { companyArea } from '../../src/phone/company-area.js';
import { keypadDigits, lookForNumbers, type NumberSearch, offerNow, writtenNumber } from '../../src/phone/look.js';
import { plivoShop, type ShopNumber, shelf } from '../support/fake-plivo-shop.js';

afterEach(() => vi.unstubAllGlobals());

const fact = (body: string, title = 'Contact') => ({ title, body });
const OFFICE = fact('Our office is at 12 Example Street, Springfield, IL 62701.');

describe('where the company is', () => {
  it.each([
    ['its phone number', [fact('Call us on (217) 555-0142.')], { from: 'phone', areaCode: '217', region: 'IL' }],
    [
      'the phone number first, with the town of the address',
      [OFFICE, fact('Phone 217-555-0142')],
      { from: 'phone', areaCode: '217', town: 'Springfield', region: 'IL' },
    ],
    [
      'the address when the only number is toll free',
      [fact('Call 800 555 0142 free'), OFFICE],
      { from: 'address', town: 'Springfield', region: 'IL' },
    ],
    ['a state by its name', [fact('We are based in Portland, Oregon.')], { town: 'Portland', region: 'OR' }],
    ['a Canadian address', [fact('Visit: Toronto, ON M5V 2T6')], { country: 'CA', town: 'Toronto', region: 'ON' }],
    ['a number of another country', [fact('Ring +44 20 7946 0958')], { country: 'GB', from: 'phone' }],
    ['nothing', [fact('We design book covers. Riley, IN charge since 2015.')], { country: 'US', from: null }],
  ])('reads %s', (_what, facts, area) => {
    expect(companyArea(facts)).toMatchObject(area);
    if (!('areaCode' in area)) expect(companyArea(facts)).not.toHaveProperty('areaCode');
  });
});

it('knows area codes, phone keys and how a number is written', () => {
  expect(areaCodesOf('IL')).toContain('217');
  expect(nearestAreaCodes('217').slice(0, 4)).toContain('309');
  expect(regionOfNumber('+12175550142')).toBe('IL');
  expect(keypadDigits('HELLO')).toBe('43556');
  expect(keypadDigits('555-CALL')).toBe('5552255');
  expect(writtenNumber('+12175550142')).toBe('(217) 555-0142');
  expect(writtenNumber('+442079460958')).toBe('+44 20 7946 0958');
});

const near = (facts: { title: string; body: string }[]) => async () => companyArea(facts);
function shop(stock: ShopNumber[], facts = [OFFICE]) {
  const plivo = plivoShop(stock);
  const numbers = plivoNumbers('MAEXAMPLE', 'token');
  return {
    ...plivo,
    numbers,
    look: (search: Partial<NumberSearch> = {}) => lookForNumbers(numbers, { limit: 20, ...search }, near(facts)),
  };
}

describe('looking at Plivo', () => {
  it('starts near the company, and only when nothing was asked', async () => {
    const s = shop([
      ...shelf('413', 'SPRINGFIELD', 2),
      ...shelf('217', 'SPRINGFIELD', 3),
      ...shelf('312', 'CHICAGO', 3),
    ]);
    const first = await s.look();
    // Springfield is in more than one state; the one of the address counts.
    expect(first.offers.map((one) => one.areaCode)).toEqual(['217', '217', '217']);
    expect(first.offers[0]).toMatchObject({ written: '(217) 555-0100', locality: 'Springfield', region: 'IL' });
    expect(first.near).toMatchObject({ from: 'address', town: 'Springfield' });
    expect(s.searches.at(-1)).toMatchObject({ city: 'SPRINGFIELD', type: 'local', country_iso: 'US' });

    const country = await s.look({ country: 'US' });
    expect(country.near).toBeUndefined();
    expect(country.offers).toHaveLength(8);
    // The nearest first here too: the company's own town leads.
    expect(country.offers[0]?.areaCode).toBe('217');

    const byPhone = await lookForNumbers(s.numbers, { limit: 20 }, near([fact('Call (312) 555-0190')]));
    expect(byPhone.asked).toEqual({ country: 'US', areaCode: '312' });
    expect(byPhone.offers).toHaveLength(3);
  });

  it('gives twenty at a time and the rest on request, each once', async () => {
    const s = shop(shelf('217', 'SPRINGFIELD', 45));
    const pages = [await s.look({ areaCode: '217' })];
    while (pages.at(-1)?.more) pages.push(await s.look({ areaCode: '217', from: pages.at(-1)?.more }));
    expect(pages.map((page) => page.offers.length)).toEqual([20, 20, 5]);
    expect(new Set(pages.flatMap((page) => page.offers.map((one) => one.e164))).size).toBe(45);
  });

  it('finds a whole state through its area codes', async () => {
    const s = shop([...shelf('217', 'SPRINGFIELD', 2), ...shelf('779', 'ROCKFORD', 2), ...shelf('212', 'NEW YORK', 2)]);
    const found = new Set<string>();
    let from: string | undefined;
    do {
      const page = await s.look({ region: 'illinois', from });
      for (const one of page.offers) found.add(one.e164);
      from = page.more;
    } while (from !== undefined);
    expect([...found].map((one) => one.slice(2, 5))).toEqual(['217', '217', '779', '779']);
    await expect(s.look({ region: 'Example' })).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('finds digits and words, right after the area code or further on', async () => {
    const s = shop([
      ...shelf('217', 'SPRINGFIELD', 30),
      { number: '12174355601', city: 'SPRINGFIELD' },
      { number: '12175543556', city: 'SPRINGFIELD' },
    ]);
    const word = await s.look({ areaCode: '217', contains: 'HELLO' });
    expect(word.asked.contains).toBe('43556');
    expect(word.offers.map((one) => one.e164)).toEqual(['+12174355601', '+12175543556']);
    expect((await s.look({ areaCode: '217', contains: '0129' })).offers.map((o) => o.e164)).toEqual(['+12175550129']);
  });

  it('tells local from toll free, and passes on prices, texts and what is demanded', async () => {
    const s = shop([
      ...shelf('217', 'SPRINGFIELD', 1, { setup_rate: '1.50000', sms_enabled: false, restriction: 'city-address' }),
      ...shelf('800', '', 2, { type: 'tollfree', monthly_rental_rate: '1.00000' }),
    ]);
    expect((await s.look({ country: 'US' })).offers).toEqual([
      expect.objectContaining({
        e164: '+12175550100',
        monthlyPrice: { amount: '0.50000', currency: 'USD' },
        oneOffPrice: { amount: '1.50000', currency: 'USD' },
        capabilities: { voice: true, sms: false },
        needs: 'address_in_town',
      }),
    ]);
    expect((await s.look({ tollFree: true })).offers.map((one) => one.e164)).toEqual(['+18005550100', '+18005550101']);
    expect((await offerNow(s.numbers, 'US', '+18005550101'))?.monthlyPrice?.amount).toBe('1.00000');
    s.take('+18005550101');
    expect(await offerNow(s.numbers, 'US', '+18005550101')).toBeUndefined();
  });

  it('offers what the company has nearby when a place has none', async () => {
    const s = shop([...shelf('309', 'PEORIA', 3), ...shelf('618', 'ALTON', 1), ...shelf('907', 'JUNEAU', 5)]);
    const code = await s.look({ areaCode: '217' });
    expect(code.offers).toEqual([]);
    expect(code.nearby).toEqual(
      expect.arrayContaining([
        { areaCode: '309', town: 'Peoria', region: 'IL' },
        { areaCode: '618', town: 'Alton', region: 'IL' },
      ]),
    );
    expect(code.nearby.map((one) => one.areaCode)).not.toContain('907');
    const town = await s.look({ town: 'Springfield', region: 'IL' });
    expect(town.nearby.map((one) => one.town)).toContain('Peoria');
    // An empty country has nowhere near to go.
    expect((await s.look({ country: 'DE', town: 'Berlin' })).offers).toEqual([]);
  });
});
