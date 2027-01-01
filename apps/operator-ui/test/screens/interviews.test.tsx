import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { IntakeCard, IntakeEdit, OperationOutput, Untrusted } from '../../src/api/operations';
import { Interviews } from '../../src/screens/Interviews';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const HEAD = {
  name: 'first-interview',
  state: 'finished' as const,
  started_at: '2026-12-20T09:00:00Z',
  updated_at: '2026-12-20T09:20:00Z',
  sessions: 1,
  receptionists: 2,
};

const card = (id: string, slug: string, more: Partial<IntakeCard> = {}): IntakeCard => ({
  id,
  slug,
  type: 'full',
  sound: null,
  booking: 'hold',
  levels: ['public'],
  audience: 'outside',
  answering: false,
  recording: false,
  memory: 'memory.builtin',
  facts: [{}],
  confirmed: true,
  answers: [
    { item: 'purpose', state: 'known' },
    { item: 'tone', state: 'assumed' },
  ],
  edited: [],
  open_questions: [],
  ...more,
});

function reviewOf(edits: IntakeEdit[] = []): { data: OperationOutput<'intake.review'>; untrusted: Untrusted } {
  const skip = new Set(edits.filter((edit) => edit.skip).map((edit) => edit.id));
  const all = [card('r1', 'example-shop'), card('r2', 'example-shop-2', { audience: 'inside' })];
  const receptionists = all
    .filter(({ id }) => !skip.has(id))
    .map((one) => {
      const edit = edits.find(({ id }) => id === one.id);
      return edit?.recording === undefined ? one : { ...one, recording: edit.recording, edited: ['recording'] };
    });
  const untrusted: Untrusted = {};
  receptionists.forEach((one, i) => {
    untrusted[`receptionists[${i}].label`] = { text: `Label ${one.id}`, source: 'party', truncated: false };
    untrusted[`receptionists[${i}].brand`] = { text: '<b>Example Shop</b>', source: 'party', truncated: false };
    untrusted[`receptionists[${i}].facts[0].title`] = { text: 'Opening hours', source: 'party', truncated: false };
    untrusted[`receptionists[${i}].facts[0].body`] = { text: 'Weekdays 9 to 5', source: 'party', truncated: false };
    untrusted[`receptionists[${i}].answers[1].value`] = { text: 'polished', source: 'party', truncated: false };
  });
  return {
    data: {
      interview: HEAD,
      receptionists,
      skipped: [...skip],
      connections: [
        { connection: 'calendar', title: 'calendar', why: 'A receptionist holds or books meetings.', connected: true },
        { connection: 'reach', title: 'number or meeting account', why: 'Callers reach it.', connected: false },
        { connection: 'contacts', title: 'contacts', why: 'It answers the team.', connected: false },
      ],
      open_questions: [],
      needs_a_person: [],
    },
    untrusted,
  };
}

function setup(more: Parameters<typeof createFakeClient>[0] = {}) {
  const { client, calls } = createFakeClient({
    'intake.list': () => ({ interviews: [HEAD] }),
    'intake.review': (input) => ({ kind: 'done', ...reviewOf(input.edits) }),
    'intake.apply': () => ({
      kind: 'pending_approval',
      approval: { id: 'ap_example', summary: 'intake.apply', expires_at: '2026-12-20T10:00:00Z' },
      untrusted: {},
    }),
    ...more,
  });
  renderScreen(<Interviews />, { services: fakeServices({ client }) });
  return calls;
}

describe('Interviews screen (S16-10)', () => {
  it('shows one card per drafted receptionist, marks assumed answers, and shows drafted words as text', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: /first-interview/ }));
    const cards = await waitFor(() => {
      const found = document.querySelectorAll('[data-card]');
      expect(found).toHaveLength(2);
      return found;
    });
    const first = within(cards[0] as HTMLElement);
    expect(first.getAllByTestId('assumed')).toHaveLength(1);
    expect((first.getByLabelText('Company, or Personal') as HTMLTextAreaElement).value).toBe('<b>Example Shop</b>');
    expect(document.querySelector('b')).toBeNull();
    // The connections in order, with a calendar connected before the interview kept.
    const connections = [...document.querySelectorAll('[data-connection]')].map((li) => li.textContent);
    expect(connections[0]).toMatch(/calendar.*already connected, kept/);
    expect(connections.map((text) => text?.split(':')[0])).toEqual([
      'calendar',
      'number or meeting account',
      'contacts',
    ]);
  });

  it('sends the edits, and creating only makes a pending approval to approve on the page', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: /first-interview/ }));
    await waitFor(() => expect(document.querySelectorAll('[data-card]')).toHaveLength(2));
    const second = within(document.querySelector('[data-card="r2"]') as HTMLElement);
    await userEvent.click(second.getByLabelText('Leave this one out'));
    await waitFor(() => expect(document.querySelectorAll('[data-card]')).toHaveLength(1));
    const first = within(document.querySelector('[data-card="r1"]') as HTMLElement);
    await userEvent.click(first.getByLabelText(/Record call audio/));
    await userEvent.click(await screen.findByRole('button', { name: 'Create 1 receptionist' }));
    expect(await screen.findByRole('button', { name: /Approve/ })).toBeTruthy();
    const applied = calls.find(({ name }) => name === 'intake.apply');
    expect(applied?.input).toEqual({
      slug: 'front-desk',
      name: 'first-interview',
      edits: [
        { id: 'r2', skip: true },
        { id: 'r1', recording: true },
      ],
    });
  });

  it('sends the first words chosen on a card, and nothing for the usual ones (PANT-3609)', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: /first-interview/ }));
    await waitFor(() => expect(document.querySelectorAll('[data-card]')).toHaveLength(2));
    const first = within(document.querySelector('[data-card="r1"]') as HTMLElement);
    const edits = () => calls.filter(({ name }) => name === 'intake.review').at(-1)?.input;
    await userEvent.click(first.getByRole('radio', { name: /^Thanks for calling/ }));
    const line = 'Thanks for calling {answers_for}, this is {name}. How can I help?';
    await waitFor(() => expect(edits()).toMatchObject({ edits: [{ id: 'r1', opening: line }] }));
    await userEvent.click(first.getByRole('radio', { name: /^Hello, this is/ }));
    await waitFor(() => expect(edits()).toEqual({ slug: 'front-desk', name: 'first-interview' }));
  });

  it('changes what callers may hear, and leaves out what was emptied (PANT-3461)', async () => {
    const calls = setup();
    await userEvent.click(await screen.findByRole('button', { name: /first-interview/ }));
    await waitFor(() => expect(document.querySelectorAll('[data-card]')).toHaveLength(2));
    const first = within(document.querySelector('[data-card="r1"]') as HTMLElement);
    const hours = first.getByLabelText('Opening hours');
    expect((hours as HTMLTextAreaElement).value).toBe('Weekdays 9 to 5');
    await userEvent.clear(hours);
    await userEvent.type(hours, 'Weekdays 9 to 6');
    await userEvent.tab();
    const edited = () => calls.filter(({ name }) => name === 'intake.review').at(-1)?.input;
    await waitFor(() =>
      expect(edited()).toMatchObject({
        edits: [{ id: 'r1', facts: [{ title: 'Opening hours', body: 'Weekdays 9 to 6' }] }],
      }),
    );
    await userEvent.clear(hours);
    await userEvent.tab();
    await waitFor(() => expect(edited()).toMatchObject({ edits: [{ id: 'r1', facts: [] }] }));
  });
});

async function createBoth() {
  await userEvent.click(await screen.findByRole('button', { name: /first-interview/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Create 2 receptionists' }));
}

it('says who is ready by the names given, not the short names (PANT-3612)', async () => {
  setup({
    'intake.review': (input) => {
      const { data, untrusted } = reviewOf(input.edits);
      const robin = { text: 'Robin', source: 'party', truncated: false } as const;
      return { kind: 'done', data, untrusted: { ...untrusted, 'receptionists[0].assistant': robin } };
    },
    'intake.apply': () => ({
      created: [
        { id: 'r1', slug: 'shop' },
        { id: 'r2', slug: 'team' },
      ],
      skipped: [],
      connections: [],
      next: 'calendar',
    }),
  });
  await createBoth();
  // The second one has no name of its own, so it goes by its company.
  expect(await screen.findByText(/^Robin and .*Example Shop.* are ready\. Talk to each one next/)).toBeTruthy();
});

it('says a refusal in plain words, never as a code or a command (PANT-3612)', async () => {
  let message = 'invalid input';
  setup({
    'intake.apply': () => {
      throw new OperationError('invalid_input', message, 400);
    },
  });
  await createBoth();
  expect(await screen.findByText(/^Nothing was created\. Something on a card cannot be used/)).toBeTruthy();
  message = 'That interview is gone; run cardea intake list front-desk.';
  await userEvent.click(screen.getByRole('button', { name: 'Create 2 receptionists' }));
  expect(await screen.findByText('Nothing was created. That interview is gone.')).toBeTruthy();
});

it('shows all test call results as text and refreshes after a real call', async () => {
  const rows =
    'example-one: rehearsed yes, score 85, real call done no, live no\nexample-two: rehearsed yes, score 60, real call done no, live no\nAdd <b>hours</b>';
  let page = rows;
  const { client, calls } = createFakeClient({
    'intake.list': () => ({ interviews: [] }),
    'intake.test_calls': () => ({ page }),
  });
  renderScreen(<Interviews />, { services: fakeServices({ client }) });
  const panel = within(screen.getByRole('region', { name: 'Test calls' }));
  await userEvent.click(panel.getByRole('button', { name: 'Show test calls' }));
  expect((await panel.findByRole('status')).textContent).toBe(rows);
  expect(calls.find((call) => call.name === 'intake.test_calls')?.input).toEqual({});
  page = rows.replace('real call done no', 'real call done yes');
  await userEvent.click(panel.getByRole('button', { name: 'Refresh test calls' }));
  expect((await panel.findByRole('status')).textContent).toBe(page);
});
