// PANT-3817 (s34): a company on the left, everyone or one of its receptionists on the right, and Conversations for
// whoever is chosen. Invented names only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConversationFilter } from '../../src/api/operations';
import { conversations, type Held } from '../support/conversations';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { callRow, ENDED, taken } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

interface Somebody {
  slug: string;
  name: string;
  job: string;
  brand?: string;
}
const ADA: Somebody = { slug: 'ada-desk', name: 'Ada', job: 'external-receptionist' };
const BRAM: Somebody = { slug: 'bram-desk', name: 'Bram', job: 'general-screener' };
const CLEO: Somebody = { slug: 'cleo-desk', name: 'Cleo', job: 'general-screener' };
const GARDEN: Somebody = { slug: 'garden', name: 'Fenn', job: 'sales', brand: 'Example Garden' };
const WORDS: Record<string, string> = {
  'external-receptionist': 'front desk',
  'general-screener': 'screener',
  sales: 'sales',
};

const HELD: Held[] = [
  { call: callRow(1, taken('m-1'), 5), by: 'ada-desk', name: 'Nora Quill', number: '+13125550142' },
  { call: callRow(2, ENDED, 10), by: 'bram-desk' },
  { call: callRow(3, ENDED, 15), by: 'cleo-desk' },
  { call: callRow(4, ENDED, 20), by: 'garden' },
];

const text = (value: string) => ({ text: value, source: 'operator' as const, truncated: false });

function app(people: Somebody[], path: string, more: Handlers = {}, width = 1200) {
  const fake = createFakeClient({
    ...defaultHandlers(),
    'receptionist.list': () => ({
      kind: 'done',
      data: {
        receptionists: people.map(({ slug, job }) => ({
          slug,
          named: false,
          job,
          audience: 'outside' as const,
          assistant: { id: slug, picture: false },
          line_ids: [],
        })),
      },
      untrusted: Object.fromEntries(
        people.flatMap((one, i) => [
          [`receptionists[${i}].brand`, text(one.brand ?? 'Example Studio')],
          [`receptionists[${i}].name`, text(`${one.name}, ${WORDS[one.job]}`)],
          [`receptionists[${i}].assistant.name`, text(one.name)],
        ]),
      ),
    }),
    'conversations.list': conversations(HELD),
    ...more,
  });
  const asked = () =>
    fake.calls.filter((c) => c.name === 'conversations.list').map((c) => c.input as ConversationFilter);
  return { calls: fake.calls, asked, ...renderApp({ path, width, services: fakeServices({ client: fake.client }) }) };
}

const ids = () => [...document.querySelectorAll<HTMLElement>('.convo')].map((row) => row.dataset.call);
const row = () => screen.getByRole('navigation', { name: 'Whose conversations' });
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

afterEach(() => window.localStorage.clear());

describe('PANT-3817 whose conversations', () => {
  it('opens on everyone of the company, each row with who handled it, and one receptionist at a press', async () => {
    const user = userEvent.setup();
    const { location, asked } = app([ADA, BRAM, CLEO, GARDEN], '/calls');
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002', 'c-0003']));
    // Never another company's.
    expect(asked().at(-1)?.slugs).toEqual(['ada-desk', 'bram-desk', 'cleo-desk']);
    expect(title()).toBe('Conversations Everyone at Example Studio');
    expect(location.history.at(-1)).toBe('/calls?co=example-studio&who=all');
    expect(document.querySelector('[data-call="c-0002"] .handled-by')?.textContent).toContain('Bram');

    const entries = within(row()).getAllByRole('link');
    expect(entries.map((one) => one.querySelector('.sr-only')?.textContent)).toEqual([
      'Everyone, 3 receptionists',
      'Ada, front desk',
      'Screeners, 2 together',
      'Bram, screener',
      'Cleo, screener',
    ]);
    expect(entries.map((one) => one.tabIndex)).toEqual([0, -1, -1, -1, -1]);

    await user.click(entries[2] as HTMLElement);
    await waitFor(() => expect(ids()).toEqual(['c-0002', 'c-0003']));
    expect(location.history.at(-1)).toContain('who=g.screeners');

    await user.click(within(row()).getByRole('link', { name: /^Bram, screener/ }));
    await waitFor(() => expect(ids()).toEqual(['c-0002']));
    expect(title()).toBe('Conversations Bram, screener');
    expect(document.querySelector('.convo .handled-by')).toBeNull();
    // Working with him now: the pages of one receptionist show him, by name.
    await user.click(screen.getByRole('link', { name: 'Talk' }));
    expect(screen.getByRole('navigation', { name: 'Whose page this is' }).textContent).toContain(
      'Showing Bram, screener',
    );
  });

  it('remembers the choice of each company, and says so when the address names somebody gone', async () => {
    window.localStorage.setItem(
      'cardea.scope',
      JSON.stringify({ co: 'example-studio', who: { 'example-studio': 'cleo-desk' } }),
    );
    const first = app([ADA, BRAM, CLEO, GARDEN], '/calls');
    await waitFor(() => expect(ids()).toEqual(['c-0003']));
    first.unmount();
    app([ADA, BRAM, CLEO, GARDEN], '/calls?who=somebody');
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002', 'c-0003']));
    expect(screen.getByText('That receptionist is not here. This is Everyone at Example Studio.')).toBeTruthy();
  });

  it('all companies here in one list, only when that is asked for', async () => {
    const user = userEvent.setup();
    app([ADA, BRAM, GARDEN], '/calls');
    await waitFor(() => expect(ids()).toHaveLength(2));
    await user.click(document.querySelector('.company-open') as HTMLElement);
    await user.click(await screen.findByRole('button', { name: /^All companies here/ }));
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002', 'c-0004']));
    expect(title()).toBe('Conversations Everyone in every company here');
  });

  it('shows the groups instead of eight faces, and the faces of the one that is open', async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...BRAM, slug: `s-${i}`, name: `Screener ${i}` }));
    const user = userEvent.setup();
    app([ADA, ...many, { ...GARDEN, brand: 'Example Studio' }], '/calls');
    await waitFor(() => expect(within(row()).getAllByRole('link')).toHaveLength(4));
    await user.click(within(row()).getByRole('link', { name: /^Screeners, 6 together/ }));
    await waitFor(() => expect(within(row()).getAllByRole('link')).toHaveLength(10));
  });

  it('draws nothing new for one receptionist', async () => {
    app([ADA], '/calls');
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(title()).toBe('Conversations');
    expect(document.querySelector('.who-bar, .phone-bar, .company-open, .handled-by')).toBeNull();
    expect(document.querySelector('.shell-top .who-open')?.textContent).toContain('Ada, front desk');
  });

  it('names who could not be read, shows the others, and reads again', async () => {
    const user = userEvent.setup();
    let broken = ['cleo-desk'];
    app([ADA, BRAM, CLEO], '/calls', { 'conversations.list': conversations(HELD, { notRead: () => broken }) });
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002']));
    expect(screen.getByText(/^Cleo, screener: the conversations could not be read/)).toBeTruthy();
    expect(screen.getByText(/2 conversations, without Cleo, screener/)).toBeTruthy();
    broken = [];
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(ids()).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('nothing at all could be read: that is said, and never "Nobody has called"', async () => {
    app([ADA, BRAM], '/calls', {
      'conversations.list': conversations(HELD, { notRead: () => ['ada-desk', 'bram-desk'] }),
    });
    expect(await screen.findByText('Your conversations could not be read. Nothing is lost.')).toBeTruthy();
    expect(screen.queryByText('Nobody has called yet')).toBeNull();
  });
});

describe('PANT-3817 a call of somebody who is not selected', () => {
  const show = {
    'calls.show': ({ slug, id }: { slug: string; id: string }) => {
      if (slug !== 'bram-desk') throw new Error('held by another');
      return { call: { ...callRow(2, ENDED, 10), id, sensitive_withheld: true } };
    },
  } as unknown as Handlers;

  it('opens from its row, and the way back is the list as it was', async () => {
    const user = userEvent.setup();
    const { location } = app([ADA, BRAM, CLEO], '/calls?when=any&type=calls', show);
    await waitFor(() => expect(ids()).toHaveLength(3));
    const list = location.history.at(-1);
    await user.click(within(document.querySelector('[data-call="c-0002"]') as HTMLElement).getByRole('link'));
    expect(await screen.findByRole('region', { name: 'Outcome' })).toBeTruthy();
    expect(document.querySelector('.call-by')?.textContent).toContain('Bram');
    await user.click(screen.getByRole('link', { name: '‹ Conversations' }));
    expect(location.history.at(-1)).toBe(list);
  });

  it('an old address asks once who holds it and gets that written in', async () => {
    const { location, calls } = app([ADA, BRAM, CLEO], '/calls/c-0002', {
      ...show,
      'conversations.find': () => ({ held_by: [{ receptionist: 'bram-desk', kind: 'conversation' }], not_read: [] }),
    });
    expect(await screen.findByRole('region', { name: 'Outcome' })).toBeTruthy();
    expect(location.history.at(-1)).toBe('/calls/c-0002?of=bram-desk');
    expect(calls.filter((c) => c.name === 'conversations.find')).toHaveLength(1);
  });

  it('says so when nobody has it', async () => {
    app([ADA, BRAM], '/calls/c-0099', { 'conversations.find': () => ({ held_by: [], not_read: [] }) });
    expect(await screen.findByText('Nobody here has this conversation')).toBeTruthy();
  });
});

describe('PANT-3817 people', () => {
  const people: Handlers = {
    'conversations.people': () => ({
      kind: 'done',
      data: {
        people: [
          {
            contact_id: 'ct_1',
            names: [{}, {}],
            calls: 3,
            first_at: callRow(1, ENDED, 5).ended_at,
            last_at: callRow(1, ENDED, 5).ended_at,
            receptionists: ['bram-desk', 'ada-desk'],
          },
        ],
        total: 1,
        withheld: { calls: 2, last_at: null },
        next: null,
        not_read: [],
      },
      untrusted: {
        'people[0].names[0].name': { text: 'Nora Quill', source: 'party', truncated: false },
        'people[0].names[1].name': { text: '<i>N. Quill</i>', source: 'party', truncated: false },
        'people[0].caller_number': { text: '+13125550142', source: 'carrier', truncated: false },
      },
    }),
  };

  it('lists each caller once with who answered, and a press shows their conversations', async () => {
    const user = userEvent.setup();
    const { location } = app([ADA, BRAM], '/calls', people);
    await user.click(await screen.findByRole('button', { name: 'People' }));
    const one = within(await screen.findByRole('list', { name: 'People who called' })).getByRole('listitem');
    for (const words of ['Nora Quill', '<i>N. Quill</i>', '+1 312 555 0142', 'Bram', 'Ada', '3 calls'])
      expect(one.textContent).toContain(words);
    expect(one.querySelector('i')).toBeNull();
    expect(screen.getByText(/^2 calls with the number withheld/)).toBeTruthy();
    expect(location.history.at(-1)).toContain('view=people');
    await user.click(within(one).getByRole('button'));
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(location.history.join(' ')).not.toContain('0142');
  });
});
