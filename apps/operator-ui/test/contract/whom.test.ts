// PANT-4260: the page and the server write and say whom a receptionist answers for in the same way.
import { expect, it } from 'vitest';
import * as server from '../../../receptionist/src/store/answers-for';
import * as page from '../../src/app/whom';

const BRANDS = ['Personal', 'personal', 'Personal: Ann Example', 'Example Studio', 'Personal Training Example', ''];
const LINES = ['Hi, {name} here from {answers_for}.', 'Thanks for calling {answers_for}.', 'Hello, this is {name}.'];

it.each(BRANDS)('reads "%s" alike', (brand) => {
  expect(page.isPersonal(brand)).toBe(server.isPersonal(brand));
  expect(page.personOf(brand)).toBe(server.personOf(brand));
  expect(page.spokenName(brand)).toBe(server.spokenName(brand));
  for (const line of LINES)
    expect(page.fillAnswersFor(line, page.spokenName(brand))).toBe(
      server.fillAnswersFor(line, server.spokenName(brand)),
    );
});

it('writes a person alike', () => {
  expect(page.personalBrand()).toBe(server.personalBrand());
  expect(page.personalBrand('Ann Example')).toBe(server.personalBrand('Ann Example'));
});
