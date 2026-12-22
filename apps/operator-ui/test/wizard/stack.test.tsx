// S11.29: the browser wizard shows "How it is built" as its fifth choice, lists the pieces with the
// recommended ones marked, and one click on "Use the recommended set" goes on with
// `stack.recommended: true`.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WizardStackRow, WizardStepView } from '../../src/api/operations';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const CHOICE_LABELS = { yes: 'skip for now', no: 'set up now' };

const ROWS: WizardStackRow[] = [
  {
    group: 'Voice',
    capability: 'voice_runtime',
    label: 'Voice runtime',
    adapter: null,
    recommended: null,
    adapterLabel: 'None',
    recommendedLabel: 'None',
    state: 'recommended',
  },
  {
    group: 'Thinking',
    capability: 'llm',
    label: 'Conversation model',
    adapter: 'llm.openai',
    recommended: 'llm.google',
    adapterLabel: 'OpenAI',
    recommendedLabel: 'Google Gemini',
    state: 'chosen',
    from: 'Where it runs',
    note: 'paid per use; <img src=x> fast',
  },
  {
    group: 'Remembering',
    capability: 'memory',
    label: 'Memory',
    adapter: 'memory.builtin',
    recommended: 'memory.builtin',
    adapterLabel: 'Built-in memory',
    recommendedLabel: 'Built-in memory',
    state: 'recommended',
    note: 'free, on this machine',
  },
  {
    group: 'Storing',
    capability: 'storage',
    label: 'Storage',
    adapter: 'storage.local',
    recommended: 'storage.local',
    adapterLabel: 'This machine',
    recommendedLabel: 'This machine',
    state: 'recommended',
  },
];

it('S11.29 lists the stack with the recommended pieces marked, and one click keeps the recommended set', async () => {
  const user = userEvent.setup();
  const choices: WizardStepView[] = ['Phone provider', 'Where it runs', 'Integrations', 'Character'].map(
    (title, i) => ({
      id: `choice.${i}`,
      choiceIndex: i,
      title,
      skipField: `choice${i}.skip`,
      fields: [
        {
          name: `choice${i}.skip`,
          label: 'Skip for now?',
          kind: 'boolean',
          required: true,
          default: false,
          labels: CHOICE_LABELS,
        },
      ],
    }),
  );
  const stack: WizardStepView = {
    id: 'choice.stack',
    choiceIndex: 4,
    title: 'How it is built',
    skipField: 'stack.recommended',
    help: [
      'The technical pieces under the receptionist. Press Enter to use the recommended set; choose each piece to swap one.',
      'Thinking · Conversation model: llm.openai (chosen in Where it runs; recommended: llm.google)',
    ].join('\n'),
    fields: [
      {
        name: 'stack.recommended',
        label: 'Use the recommended set?',
        kind: 'boolean',
        required: true,
        default: true,
        labels: { yes: 'use the recommended set', no: 'choose each piece' },
      },
    ],
    stack: ROWS,
  };
  const steps = [...choices, stack];
  const review = 'How it is built: the recommended set';
  const { client, calls } = createFakeClient({
    'wizard.next': ({ answers }) => {
      const next = steps.find((step) => step.skipField && answers[step.skipField] === undefined) ?? null;
      return {
        steps,
        next,
        progress: { index: next ? steps.indexOf(next) : steps.length, total: steps.length },
        protected_values: [],
        unavailable: [],
        problems: [],
        review: next ? [] : [review],
      };
    },
  });
  renderScreen(<Wizard />, { services: fakeServices({ client }) });
  const click = async (name: string) => user.click(await screen.findByRole('button', { name }));
  for (const choice of choices) {
    expect(await screen.findByRole('heading', { name: choice.title })).toBeTruthy();
    await click('Skip for now');
  }

  // The fifth choice: five progress dots, the fifth current.
  expect(await screen.findByRole('heading', { name: 'How it is built' })).toBeTruthy();
  const dots = within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem');
  expect(dots).toHaveLength(5);
  expect(dots[4]?.getAttribute('aria-current')).toBe('step');

  // Every piece is listed once, the recommended ones marked, the chosen one with its recommendation.
  const list = screen.getByRole('list', { name: 'How it is built' });
  const rows = within(list).getAllByRole('listitem');
  // Each adapter by its plain label (PANT-2740); the ids only under "Technical names", closed at first.
  expect(rows.map((row) => row.textContent)).toEqual([
    'Voice · Voice runtime None Recommended',
    'Thinking · Conversation model OpenAI Chosen in Where it runs; recommended: Google Geminipaid per use; <img src=x> fast',
    'Remembering · Memory Built-in memory Recommendedfree, on this machine',
    'Storing · Storage This machine Recommended',
  ]);
  expect(list.textContent).not.toMatch(/llm\.|memory\.builtin|storage\.local/);
  const technical = screen.getByText('Technical names').closest('details');
  expect(technical?.open).toBe(false);
  expect(technical?.textContent).toContain('Conversation model: llm.openai');
  expect(within(list).getAllByText('Recommended')).toHaveLength(3);
  // A note is text: nothing in it becomes markup.
  expect(list.querySelector('img')).toBeNull();
  // The help's own copy of the list is not shown beside it.
  expect(screen.queryByText(/chosen in Where it runs; recommended/)).toBeNull();

  // Both ways on are offered; the recommended set is the primary button, so Enter takes it (PANT-3162, #12).
  expect(screen.getByRole('button', { name: 'Choose each piece' }).getAttribute('type')).not.toBe('submit');
  expect(screen.getByRole('button', { name: 'Use the recommended set' }).getAttribute('type')).toBe('submit');
  await click('Use the recommended set');
  expect(await screen.findByText(review)).toBeTruthy();
  expect(calls.at(-1)?.input).toEqual({
    answers: { ...Object.fromEntries(choices.map((choice) => [choice.skipField, true])), 'stack.recommended': true },
  });
});
