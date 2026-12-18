import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

it('S11.06 counts choices, skips their fields and drops a discarded branch after Back', async () => {
  const user = userEvent.setup();
  const choices = ['Phone provider', 'Where it runs', 'Integrations', 'Character'].map((title, i) => ({
    id: String(i),
    choiceIndex: i,
    title,
    skipField: `choice${i}.skip`,
    fields: [
      { name: `choice${i}.skip`, label: 'Skip for now?', kind: 'boolean' as const, required: true, default: false },
    ],
  }));
  const detail = {
    id: 'detail',
    choiceIndex: 0,
    title: 'Provider details',
    fields: [{ name: 'provider', label: 'Provider', kind: 'text' as const, required: false }],
  };
  const steps = [...choices.slice(0, 1), detail, ...choices.slice(1)];
  const command = 'Skipped for now. To set it up later, in the terminal: cardea settings wizard studio numbers';
  const { client, calls } = createFakeClient({
    'wizard.next': ({ answers }) => {
      const next =
        steps.find((step) =>
          'skipField' in step
            ? answers[step.skipField] === undefined
            : answers['choice0.skip'] === false && answers.provider === undefined,
        ) ?? null;
      return {
        steps,
        next,
        progress: { index: next ? steps.indexOf(next) : steps.length, total: steps.length },
        protected_values: [],
        unavailable: [],
        problems: [],
        review: next ? [] : [command],
      };
    },
  });
  renderScreen(<Wizard />, { services: fakeServices({ client }) });
  const click = async (name: string) => user.click(await screen.findByRole('button', { name }));
  await click('Set up now');
  await user.type(await screen.findByRole('textbox'), 'abandoned');
  await click('Back');
  for (const choice of choices) {
    expect(await screen.findByRole('heading', { name: choice.title })).toBeTruthy();
    const dots = within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem');
    expect(dots).toHaveLength(4);
    expect(dots[Number(choice.id)]?.getAttribute('aria-current')).toBe('step');
    await click('Skip for now');
  }
  expect(await screen.findByText(command)).toBeTruthy();
  expect(calls.at(-1)?.input).toEqual({ answers: Object.fromEntries(choices.map((item) => [item.skipField, true])) });
});
