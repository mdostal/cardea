// PANT-3520: the Knowledge screen. It asks one thing first, shows what was found as text with its page, never keeps a
// price or an opening time together with other facts, and asks for one approval of exactly the list that is shown.
// Invented facts only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { KnowledgeFact, KnowledgeList, Untrusted } from '../../src/api/operations';
import { ApproveHere } from '../../src/app/ApproveHere';
import { Knowledge } from '../../src/screens/Knowledge';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakePerson, fakeServices, renderWithServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

const PAGE = 'https://www.example.com/prices';
const LIST = '0123456789abcdef';
type Told = Partial<KnowledgeFact> & { title: string; body: string };

const EMPTY: KnowledgeList = {
  receptionist: SLUG,
  reading: null,
  facts: [],
  list: null,
  kept: 0,
  open: 0,
  others: [],
  looks: [],
  gaps: [{ id: 'hours', code: 'h', question: 'When are you open?' }],
  receptionists: [
    { slug: SLUG, uses: true, answering: false, why_not: null, changes: [], changes_answering: ['It will answer.'] },
    {
      slug: 'sales',
      uses: false,
      answering: true,
      why_not: null,
      changes: ['sales may use them.'],
      changes_answering: [],
    },
    { slug: 'guard', uses: false, answering: false, why_not: 'It answers nobody.', changes: [], changes_answering: [] },
  ],
};

function stand(told: Told[], more: Partial<KnowledgeList> = {}, handlers: Handlers = {}) {
  const untrusted: Untrusted = {};
  const mark = (path: string, text: string) => {
    untrusted[path] = { text, source: 'party', truncated: false };
  };
  const facts = told.map(({ title, body, ...fact }, i): KnowledgeFact => {
    mark(`facts[${i}].title`, title);
    mark(`facts[${i}].body`, body);
    mark(`facts[${i}].source`, PAGE);
    return {
      id: i + 1,
      group: 'prices',
      use: 'say',
      from: 'site',
      state: 'open',
      edited: false,
      change: 'new',
      gone: false,
      look: false,
      entry: null,
      ...fact,
    };
  });
  const changed = { added: 1, left_out: 0, open: 0, kept: 0 };
  const { client, calls } = createFakeClient({
    'knowledge.facts.list': () => ({ kind: 'done', data: { ...EMPTY, facts, ...more }, untrusted }),
    'knowledge.facts.choose': () => changed,
    'knowledge.facts.add': () => changed,
    'knowledge.facts.text': () => changed,
    ...handlers,
  });
  renderScreen(<Knowledge />, { services: fakeServices({ client }) });
  const sent = (name: string) => calls.filter((call) => call.name === name).map(({ input }) => input);
  return { user: userEvent.setup(), sent };
}

it('asks for the web address first, and takes text instead when there is no website', async () => {
  const { user, sent } = stand(
    [],
    {},
    {
      'knowledge.site.read': () => ({ state: 'reading', reason: null, pages: 0, open: 0 }),
    },
  );
  await user.type(await screen.findByLabelText('Web address'), 'example.com');
  await user.click(screen.getByRole('button', { name: 'Read my website' }));
  expect(sent('knowledge.site.read')).toEqual([{ slug: SLUG, address: 'example.com' }]);

  await user.click(screen.getByRole('button', { name: 'I have no website' }));
  expect(screen.queryByLabelText('Web address')).toBeNull();
  await user.type(screen.getByLabelText('Paste some text'), 'We fix bikes');
  await user.click(screen.getByRole('button', { name: 'Use this text' }));
  await waitFor(() => expect(sent('knowledge.facts.text')).toEqual([{ slug: SLUG, from: { text: 'We fix bikes' } }]));
});

it('says why a website could not be read', async () => {
  stand([], {
    reading: {
      state: 'failed',
      reason: 'The website did not answer.',
      pages: [],
      left_out: 0,
      started_at: '',
      ended_at: '',
    },
  });
  expect(await screen.findByText('The website did not answer.')).toBeTruthy();
  expect(screen.getByLabelText('Web address')).toBeTruthy();
});

it('shows page text as text, and never keeps a price together with others', async () => {
  const { user, sent } = stand([
    { title: 'Sign', body: '<img src=x onerror=alert(1)> from $400', look: true },
    { title: 'Terms', body: 'Half now' },
    { title: 'Rush', body: 'On request' },
  ]);
  const prices = await screen.findByRole('region', { name: 'Prices' });
  expect(prices.textContent).toContain('<img src=x onerror=alert(1)> from $400');
  expect(prices.querySelector('img')).toBeNull();
  expect(within(prices).getAllByText(PAGE)).toHaveLength(3);
  expect(within(prices).queryAllByRole('link')).toEqual([]);
  await user.click(within(prices).getByRole('button', { name: 'Keep these 2' }));
  await user.click(within(prices).getByRole('button', { name: 'Keep: Sign' }));
  await user.click(within(prices).getByRole('button', { name: 'Drop: Rush' }));
  expect(sent('knowledge.facts.choose')).toEqual([
    { slug: SLUG, keep: [2, 3] },
    { slug: SLUG, keep: [1] },
    { slug: SLUG, drop: [3] },
  ]);
});

it('takes a typed answer to what is missing', async () => {
  const { user, sent } = stand([{ title: 'Sign', body: 'Painted' }]);
  await user.type(await screen.findByRole('textbox', { name: 'When are you open?' }), 'Weekdays');
  await user.click(screen.getByRole('button', { name: 'Add the answer: When are you open?' }));
  await waitFor(() =>
    expect(sent('knowledge.facts.add')).toEqual([
      { slug: SLUG, group: 'contact', title: 'Opening hours', body: 'Weekdays' },
    ]),
  );
});

it('asks for one approval of the shown list for every chosen receptionist', async () => {
  const { user, sent } = stand(
    [{ title: 'Sign', body: 'Painted', state: 'kept' }],
    { list: LIST, kept: 1 },
    {
      'knowledge.facts.share': () => ({
        kind: 'pending_approval',
        approval: { id: 'approval-0001', summary: 'Share', expires_at: '2026-12-25T10:00:00Z' },
        untrusted: {},
      }),
    },
  );
  const share = await screen.findByRole('region', { name: 'Let callers hear it' });
  expect(within(share).getByRole('checkbox', { name: 'guard' })).toHaveProperty('disabled', true);
  await user.click(within(share).getByRole('checkbox', { name: 'sales' }));
  expect(within(share).getByText('sales may use them.')).toBeTruthy();
  await user.click(within(share).getByRole('checkbox', { name: 'Switch on answering' }));
  expect(within(share).getByText('It will answer.')).toBeTruthy();
  await user.click(within(share).getByRole('button', { name: 'Read it once more and approve' }));
  expect(await within(share).findByRole('button', { name: 'Approve' })).toBeTruthy();
  expect(sent('knowledge.facts.share')).toEqual([{ slug: SLUG, list: LIST, others: ['sales'], answering: true }]);
});

it('says the facts shared before are kept until answering is on, and asks once to switch it on (PANT-3553)', async () => {
  const { user, sent } = stand(
    [{ title: 'Sign', body: 'Painted', state: 'shared' }],
    {},
    {
      'knowledge.facts.share': () => ({
        kind: 'pending_approval',
        approval: { id: 'approval-0003', summary: 'Share', expires_at: '2026-12-25T10:00:00Z' },
        untrusted: {},
      }),
    },
  );
  const share = await screen.findByRole('region', { name: 'Let callers hear it' });
  expect(within(share).getByText(/^1 fact is kept\. Callers hear it once answering is on/)).toBeTruthy();
  expect(within(share).getByText('It will answer.')).toBeTruthy();
  await user.click(within(share).getByRole('button', { name: 'Switch on answering' }));
  expect(await within(share).findByRole('button', { name: 'Approve' })).toBeTruthy();
  expect(sent('knowledge.facts.share')).toEqual([{ slug: SLUG, list: 'shared', others: [], answering: true }]);
});

it('an older receptionist: its public facts are kept, not heard, and one approval names each switch (PANT-3557)', async () => {
  // Made by an older version: public facts, no answer rules, the level basic. The server names each switch.
  const switches = [
    'Answering is switched on for studio: it answers questions from public facts, on calls, in meetings and in its connected channels.',
    'Answer rules for studio: it answers from public FAQs, offers and info.',
    'Level for studio: basic to responding.',
    'May respond for studio: off to on.',
  ];
  const { user, sent } = stand(
    [
      { title: 'Parking', body: 'Behind the shop', state: 'shared', group: 'company', entry: 'parking' },
      { title: 'Hours', body: 'Nine to five', state: 'shared', group: 'contact', entry: 'hours' },
    ],
    {
      others: [{ id: 'older-fact' }],
      receptionists: [
        { slug: SLUG, uses: true, answering: false, why_not: null, changes: [], changes_answering: switches },
      ],
    },
    {
      'knowledge.facts.share': () => ({
        kind: 'pending_approval',
        approval: { id: 'approval-0004', summary: 'Switch on answering', expires_at: '2026-12-25T10:00:00Z' },
        untrusted: {},
      }),
    },
  );
  const share = await screen.findByRole('region', { name: 'Let callers hear it' });
  expect(within(share).getByText(/^3 facts are kept\. Callers hear them once answering is on/)).toBeTruthy();
  const named = within(within(share).getByRole('list', { name: 'What else changes' })).getAllByRole('listitem');
  expect(named.map((item) => item.textContent)).toEqual(switches);
  // Nothing says callers hear these yet.
  expect(screen.queryByText('Callers hear this')).toBeNull();
  expect(screen.queryByText(/Already shared/)).toBeNull();
  expect(screen.getAllByText('Kept, heard once answering is on')).toHaveLength(2);
  expect(screen.getByText('Kept, added elsewhere (1)')).toBeTruthy();
  expect(screen.getByText('Callers hear these once answering is on.')).toBeTruthy();

  await user.click(within(share).getByRole('button', { name: 'Switch on answering' }));
  expect(await within(share).findByRole('button', { name: 'Approve' })).toBeTruthy();
  expect(sent('knowledge.facts.share')).toEqual([{ slug: SLUG, list: 'shared', others: [], answering: true }]);
});

it('a shared fact is heard once answering is on', async () => {
  stand([{ title: 'Sign', body: 'Painted', state: 'shared', entry: 'sign' }], {
    receptionists: [{ slug: SLUG, uses: true, answering: true, why_not: null, changes: [], changes_answering: [] }],
  });
  expect(await screen.findByText('Callers hear this')).toBeTruthy();
  expect(screen.queryByText('Kept, heard once answering is on')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Let callers hear it' })).toBeNull();
});

it('an outdated change has no Approve button and can be removed', async () => {
  const refused: string[] = [];
  renderWithServices(
    <ApproveHere id="approval-0002" />,
    fakeServices({
      person: {
        ...fakePerson(),
        look: async () => ({ summary: 'Share', details: [], terminal_only: false, outdated: 'Outdated: ask again.' }),
        refuse: async (id) => {
          refused.push(id);
        },
      },
    }),
  );
  expect(await screen.findByText('Outdated: ask again.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Remove it' }));
  await waitFor(() => expect(refused).toEqual(['approval-0002']));
});
