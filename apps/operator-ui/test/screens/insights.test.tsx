// PANT-3892 (s34): Insights for everyone or one receptionist. Every number opens Conversations with the same people,
// line and time; one receptionist is compared with nobody; what is not counted is said and never 0. Invented names only.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConversationFilter, Insights } from '../../src/api/operations';
import { browserZone } from '../../src/records/filters';
import { boundsOf } from '../../src/records/period';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { figures, insights } from '../support/insights';
import { fakeServices, renderApp } from '../support/render';

const PEOPLE = [
  ['ada-desk', 'Ada', 'external-receptionist', 'front desk'],
  ['bram-desk', 'Bram', 'general-screener', 'screener'],
  ['cleo-desk', 'Cleo', 'sales', 'sales'],
] as const;
const words = (text: string) => ({ text, source: 'operator' as const, truncated: false });

const ADA = figures({
  conversations: 12,
  calls: 9,
  answered: 7,
  missed: 2,
  people: 6,
  put_through: 3,
  messages: 1,
  booked: 1,
  meetings: 3,
  talked_seconds: 4_500,
  scored: 22,
  score: 81,
  follow_ups: 2,
  follow_ups_late: 1,
});
const BRAM = figures({ conversations: 5, calls: 5, answered: 4, missed: 1, people: 5, scored: 4, talked_seconds: 40 });
const ALL = figures({
  ...ADA,
  conversations: 17,
  calls: 14,
  answered: 11,
  missed: 3,
  people: 10,
  scored: 26,
  score: 79,
  withheld: 1,
  talked_seconds: 4_540,
});
const day = (n: number) => new Date(2026, 0, n).toISOString();
const BUSY = insights({
  receptionists: [
    // The service has them by short name; the page in the order of the faces.
    { receptionist: 'cleo-desk', figures: figures(), before: figures() },
    { receptionist: 'bram-desk', figures: BRAM, before: figures() },
    { receptionist: 'ada-desk', figures: ADA, before: figures() },
  ],
  total: { figures: ALL, before: figures({ calls: 8, missed: 3, people: 12 }) },
  over_time: {
    step: 'day',
    parts: [
      { since: day(1), until: day(2), answered: 7, missed: 0 },
      { since: day(2), until: day(3), answered: 4, missed: 3 },
    ],
  },
  by_hour: insights().by_hour.map((one) => (one.from_hour === 8 ? { ...one, answered: 4, missed: 3 } : one)),
});

function app(path: string, answer: Insights | (() => Insights) = BUSY, people = 3, width = 1200) {
  const fake = createFakeClient({
    ...defaultHandlers(),
    'receptionist.list': () => ({
      kind: 'done',
      data: {
        receptionists: PEOPLE.slice(0, people).map(([slug, , job]) => ({
          slug,
          named: false,
          job,
          audience: 'outside' as const,
          assistant: { id: slug, picture: false },
          line_ids: [],
        })),
      },
      untrusted: Object.fromEntries(
        PEOPLE.slice(0, people).flatMap(([, name, , job], i) => [
          [`receptionists[${i}].brand`, words('Example Studio')],
          [`receptionists[${i}].name`, words(`${name}, ${job}`)],
          [`receptionists[${i}].assistant.name`, words(name)],
        ]),
      ),
    }),
    'insights.show': () => (typeof answer === 'function' ? answer() : answer),
  });
  const asked = (name: string) => fake.calls.filter((c) => c.name === name).map((c) => c.input as ConversationFilter);
  return { asked, ...renderApp({ path, width, services: fakeServices({ client: fake.client }) }) };
}

const table = (name: string) => screen.findByRole('table', { name });
const hrefOf = (element: HTMLElement) => decodeURIComponent(element.getAttribute('href') ?? '');

afterEach(() => window.localStorage.clear());

describe('PANT-3892 Insights', () => {
  it('has a line for each and one for all, in the order of the faces, each number with its list', async () => {
    const { asked } = app('/insights');
    const did = await table('Who did what');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Insights Everyone at Example Studio');
    // A week unless asked otherwise, by the clock of the browser.
    expect(asked('insights.show').at(-1)).toMatchObject({
      slugs: ['ada-desk', 'bram-desk', 'cleo-desk'],
      ...boundsOf('week', { from: null, to: null }, new Date()),
      time_zone: browserZone(),
    });
    const heads = within(did).getAllByRole('rowheader');
    expect(heads.map((one) => one.textContent)).toEqual([
      'AAda, front desk, only these figures',
      'BBram, screener, only these figures',
      'CCleo, sales, only these figures',
      'Together',
    ]);
    // Nobody typed anything, so there is no column for it; three meetings give theirs.
    const columns = within(did)
      .getAllByRole('columnheader')
      .map((one) => one.textContent);
    expect(columns).toContain('Meetings');
    expect(columns).not.toContain('Typed');

    const link = (name: string) => within(did).getByRole('link', { name });
    expect(hrefOf(link('2 missed calls, Ada, front desk'))).toBe('/calls?when=week&type=missed&who=ada-desk');
    expect(hrefOf(link('1 missed call, Bram, screener'))).toBe('/calls?when=week&type=missed&who=bram-desk');
    expect(hrefOf(link('3 missed calls, Everyone at Example Studio'))).toBe('/calls?when=week&type=missed&who=all');
    expect(hrefOf(link('3 calls put through, Ada, front desk'))).toContain('type=calls&only=put_through');
    expect(hrefOf(link('6 people, Ada, front desk'))).toContain('view=people');
    expect(hrefOf(link('1 h 15 min in 12 conversations, Ada, front desk'))).toBe('/calls?when=week&who=ada-desk');
    // A real 0 opens nothing.
    expect(did.querySelector('[data-of="cleo-desk"] [data-figure="calls"]')?.innerHTML).not.toContain('href');
  });

  it('gives a score from 20 scored conversations on, and says how many there are below that', async () => {
    app('/insights');
    const went = await table('How it went');
    const score = (of: string) => went.querySelector(`[data-of="${of}"] [data-figure="score"]`)?.textContent;
    expect(score('ada-desk')).toBe('81 over 22 scored conversations, Ada, front desk');
    expect(score('bram-desk')).toBe('4 of 20 scored conversations, too few for a score, Bram, screener');
    expect(score('cleo-desk')).toBe('None scored');
  });

  it('compares with the time before in words, and says which time that is', async () => {
    app('/insights');
    await table('Who did what');
    const tiles = [...document.querySelectorAll('.figure-tiles a')].map((one) => one.textContent);
    expect(tiles).toEqual([
      'Calls 14 6 more than before',
      'Missed 3 Same as before',
      'People 10 2 fewer than before',
      'Follow-ups open 2 1 late',
    ]);
    expect(document.querySelector('.compared')?.textContent).toMatch(/^“Before” is .+1 call with the number withheld/);
  });

  it('sorts by a figure at a press, and says so', async () => {
    const user = userEvent.setup();
    app('/insights');
    const did = await table('Who did what');
    const first = () => within(did).getAllByRole('rowheader')[0]?.textContent;
    await user.click(within(did).getByRole('button', { name: 'Calls' }));
    expect(first()).toContain('Ada');
    const column = () => within(did).getByRole('columnheader', { name: 'Calls' }).getAttribute('aria-sort');
    expect(column()).toBe('descending');
    await user.click(within(did).getByRole('button', { name: 'Calls' }));
    expect(column()).toBe('ascending');
    expect(first()).toContain('Cleo');
    await user.click(within(did).getByRole('button', { name: 'Calls' }));
    expect(column()).toBeNull();
    // All together stays the last line.
    expect(within(did).getAllByRole('rowheader').at(-1)?.textContent).toBe('Together');
  });

  it('has every picture as numbers too: the pictures are hidden from a screen reader and the Tab key', async () => {
    const user = userEvent.setup();
    app('/insights');
    await table('Who did what');
    for (const picture of document.querySelectorAll('.who-did, .chart-columns')) {
      expect(picture.closest('[aria-hidden="true"]')).toBeTruthy();
      for (const link of picture.querySelectorAll('a')) expect(link.tabIndex).toBe(-1);
    }
    const days = screen.getByRole('region', { name: 'Calls per day' });
    await user.click(within(days).getByText('The numbers as a table'));
    const second = within(days).getByRole('link', { name: /^3 missed calls, Fri, Jan 2/ });
    expect(hrefOf(second)).toBe('/calls?when=own&from=2026-01-02&to=2026-01-02&type=missed&who=all');
    const hours = screen.getByRole('region', { name: 'Missed calls by hour' });
    await user.click(within(hours).getByText('The numbers as a table'));
    expect(hrefOf(within(hours).getByRole('link', { name: /^3 missed calls, 8/ }))).toBe(
      '/calls?when=week&hours=8-10&type=missed&who=all',
    );
  });

  it('a number opens its conversations: the list asks for the same and says what it is narrowed to', async () => {
    const user = userEvent.setup();
    const { asked, location } = app('/insights?when=month&line=ln_main');
    const did = await table('Who did what');
    await user.click(within(did).getByRole('link', { name: /^3 calls put through, Ada/ }));
    await screen.findByRole('heading', { level: 1, name: /^Conversations/ });
    const month = boundsOf('month', { from: null, to: null }, new Date());
    await waitFor(() =>
      expect(asked('conversations.list').at(-1)).toMatchObject({
        slugs: ['ada-desk'],
        types: ['call'],
        only: 'put_through',
        line: 'ln_main',
        ...month,
      }),
    );
    const only = screen.getByRole('button', { name: /not only: Put through/ });
    await user.click(only);
    expect(asked('conversations.list').at(-1)).not.toHaveProperty('only');
    expect(location.history.at(-1)).not.toContain('only=');
  });

  it('one receptionist: its own figures, and no comparison with others', async () => {
    const one = insights({
      ...BUSY,
      receptionists: [{ receptionist: 'ada-desk', figures: ADA, before: null }],
      total: { figures: ADA, before: null },
      before: null,
    });
    app('/insights', one, 1);
    await screen.findByRole('heading', { name: 'What happened' });
    expect(screen.queryByRole('table', { name: 'Who did what' })).toBeNull();
    expect(document.querySelector('.who-did')).toBeNull();
    expect(document.querySelector('[data-figure="missed"] dd a')?.getAttribute('href')).toBe(
      '/calls?when=week&type=missed',
    );
    expect(screen.getByText(/there is nothing to compare with/)).toBeTruthy();
  });

  it('choosing somebody in the row of faces stays on Insights with the time chosen', async () => {
    const user = userEvent.setup();
    const { asked, location } = app('/insights');
    await table('Who did what');
    await user.selectOptions(screen.getByLabelText('When'), 'month');
    await user.click(
      within(screen.getByRole('navigation', { name: 'Whose conversations' })).getByRole('link', { name: /^Bram/ }),
    );
    await waitFor(() => expect(asked('insights.show').at(-1)?.slugs).toEqual(['bram-desk']));
    expect(location.history.at(-1)).toBe('/insights?who=bram-desk&when=month');
  });

  it('says what is not counted and not recorded, and shows no 0 for it', async () => {
    app('/insights');
    await table('Who did what');
    const said = screen.getByRole('region', { name: 'Not on this page' }).textContent;
    expect(said).toContain('Mail threads, LinkedIn conversations');
    expect(said).toContain('How soon you called back');
    expect(said).toContain('Tests on the Talk page');
    for (const one of screen.getAllByRole('columnheader')) expect(one.textContent).not.toMatch(/mail|linkedin/i);
  });

  it('a new install hears what will be here; an empty time offers everything', async () => {
    const user = userEvent.setup();
    const none = { total: { figures: figures(), before: null }, before: null };
    const fresh = app('/insights', insights({ ...none, period: { ...insights().period, first_at: null } }));
    await screen.findByRole('heading', { name: 'Nothing to show yet' });
    expect(screen.getByText(/After the first call you see here who answered/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Get a phone number' })).toBeTruthy();
    fresh.unmount();

    const { location } = app('/insights', insights(none));
    await screen.findByRole('heading', { name: 'No conversations in the last 7 days.' });
    await user.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(location.history.at(-1)).toContain('when=any');
  });

  it('names whom it could not read, keeps the others, and asks again', async () => {
    const user = userEvent.setup();
    let broken = ['cleo-desk'];
    const answer = () => insights({ ...BUSY, receptionists: BUSY.receptionists.slice(1), not_read: broken });
    app('/insights', answer);
    await screen.findByText(/^Cleo, sales: the conversations could not be read/);
    await table('Who did what');
    broken = [];
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/could not be read/)).toBeNull());
  });

  it('is in the menu, in "Find a page" and under the keys g i', async () => {
    const user = userEvent.setup();
    const { location } = app('/home');
    await screen.findByRole('heading', { level: 1 });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('gi');
    await table('Who did what');
    expect(location.history.at(-1)).toContain('/insights');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox', { name: 'Find a page' }), 'who did');
    const pages = screen.getByRole('listbox', { name: 'Pages' });
    expect(within(pages).getAllByRole('option')[0]?.textContent).toContain('Insights');
  });
});
