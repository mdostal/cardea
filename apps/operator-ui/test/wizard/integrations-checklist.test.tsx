// PANT-3161: the integrations are one checklist of boxes, only a ticked box opens its picker, and the
// progress says where the step sits in its section, with a bar over the whole plan.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WizardAnswers, WizardStepView } from '../../src/api/operations';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const box = (name: string, label: string) => ({
  name,
  label,
  kind: 'boolean' as const,
  required: true,
  default: false,
  display: 'checkbox' as const,
  labels: { yes: 'connect', no: 'not now' },
});

function plan(answers: WizardAnswers) {
  const ticked = answers['integrations.calendar'] === true;
  const of = ticked ? 3 : 2;
  const steps: WizardStepView[] = [
    {
      id: 'choice.integrations',
      choiceIndex: 0,
      skipField: 'integrations.skip',
      title: 'Integrations',
      section: { title: 'Integrations', step: 1, of },
      fields: [{ name: 'integrations.skip', label: 'Skip for now?', kind: 'boolean', required: true, default: false }],
    },
    {
      id: 'integrations_connect',
      choiceIndex: 0,
      title: 'What to connect',
      section: { title: 'Integrations', step: 2, of },
      fields: [box('integrations.calendar', 'Calendar'), box('integrations.more', 'More integrations')],
    },
    ...(ticked
      ? [
          {
            id: 'adapters.calendar',
            choiceIndex: 0,
            title: 'Calendar',
            section: { title: 'Integrations', step: 3, of },
            fields: [{ name: 'adapters.calendar', label: 'Calendar', kind: 'text' as const, required: false }],
          },
        ]
      : []),
  ];
  const next =
    answers['integrations.skip'] === undefined
      ? steps[0]
      : answers['integrations.calendar'] === undefined
        ? steps[1]
        : ticked && answers['adapters.calendar'] === undefined
          ? steps[2]
          : undefined;
  return {
    steps,
    next: next ?? null,
    progress: { index: next ? steps.indexOf(next) : steps.length, total: steps.length },
    protected_values: [],
    unavailable: [],
    problems: [],
    review: next ? [] : ['Calendar: connected'],
  };
}

it('PANT-3161 ticks a box to open its picker and shows the step of the section with a bar', async () => {
  const user = userEvent.setup();
  const { client, calls } = createFakeClient({ 'wizard.next': ({ answers }) => plan(answers) });
  renderScreen(<Wizard />, { services: fakeServices({ client }) });
  const bar = () => screen.getByRole('progressbar', { name: 'Setup progress' });

  await user.click(await screen.findByRole('button', { name: 'Set up now' }));
  expect(await screen.findByRole('heading', { level: 2, name: 'What to connect' })).toBeTruthy();
  expect(screen.getByText('Integrations · step 2 of 2')).toBeTruthy();
  expect(bar().getAttribute('max')).toBe('2');
  expect(bar().getAttribute('value')).toBe('1');

  // One box per integration, unticked, instead of a yes/no pair.
  const calendar = screen.getByRole('checkbox', { name: /Calendar/ }) as HTMLInputElement;
  expect(calendar.checked).toBe(false);
  expect((screen.getByRole('checkbox', { name: /More integrations/ }) as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('radio', { name: 'connect' })).toBeNull();

  await user.click(calendar);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(calls.at(-1)?.input).toEqual({
    answers: { 'integrations.skip': false, 'integrations.calendar': true, 'integrations.more': false },
  });
  // The ticked box opened its picker; the count follows.
  expect(await screen.findByText('Integrations · step 3 of 3')).toBeTruthy();
  expect(screen.getByRole('textbox', { name: /Calendar/ })).toBeTruthy();
  expect(bar().getAttribute('max')).toBe('3');
  expect(bar().getAttribute('value')).toBe('2');
});
