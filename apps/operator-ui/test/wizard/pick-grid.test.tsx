// PANT-3395: tick boxes and the "who does what" grid, drawn from the step `wizard.next` returned.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it } from 'vitest';
import type { WizardAnswers, WizardFieldView, WizardStepView } from '../../src/api/operations';
import { Field } from '../../src/wizard/Field';
import { PickGrid } from '../../src/wizard/PickGrid';

const PEOPLE = [
  { value: 'nora', label: 'Nora' },
  { value: 'ada', label: 'Ada' },
];
const pick = (name: string): WizardFieldView => ({
  name,
  label: name,
  kind: 'multi',
  required: true,
  choices: ['nora', 'ada'],
  options: PEOPLE,
});
const STEP = {
  id: 'who_does_what',
  title: 'Who does what?',
  fields: [pick('sales.pick'), { ...pick('sales.usual'), kind: 'choice' }],
  grid: { rows: [{ label: 'Sales', pick: 'sales.pick', usual: 'sales.usual' }] },
} as unknown as WizardStepView;

function Grid({ seen }: { seen: { now: WizardAnswers } }) {
  const [answers, setAnswers] = useState<WizardAnswers>({ 'sales.pick': 'nora', 'sales.usual': 'nora' });
  seen.now = answers;
  return (
    <PickGrid
      step={STEP}
      answers={answers}
      onChange={(name, value) => setAnswers((before) => ({ ...before, [name]: value }))}
      problemOf={() => undefined}
    />
  );
}

function Boxes({ seen }: { seen: { now: WizardAnswers } }) {
  const [value, setValue] = useState<string | boolean>('ada');
  seen.now = { who: value };
  return <Field field={{ ...pick('who'), label: 'Who?' }} value={value} onChange={setValue} />;
}

it('several assistants may do a role, and the usual one is always one of the ticked', async () => {
  const user = userEvent.setup();
  const seen = { now: {} as WizardAnswers };
  render(<Grid seen={seen} />);
  // One ticked: nothing to choose between.
  expect(screen.queryByRole('radio')).toBeNull();

  await user.click(screen.getByRole('checkbox', { name: 'Ada may do Sales' }));
  expect(seen.now).toEqual({ 'sales.pick': 'nora,ada', 'sales.usual': 'nora' });
  await user.click(screen.getByRole('radio', { name: 'Ada is the usual one for Sales' }));
  expect(seen.now['sales.usual']).toBe('ada');

  // Unticking the usual one makes the one left the usual one.
  await user.click(screen.getByRole('checkbox', { name: 'Ada may do Sales' }));
  expect(seen.now).toEqual({ 'sales.pick': 'nora', 'sales.usual': 'nora' });
  await user.click(screen.getByRole('checkbox', { name: 'Nora may do Sales' }));
  expect(seen.now).toEqual({ 'sales.pick': '', 'sales.usual': '' });
});

it('a tick-box field answers with the ticked ids in the order of the choices', async () => {
  const user = userEvent.setup();
  const seen = { now: {} as WizardAnswers };
  render(<Boxes seen={seen} />);
  expect((screen.getByRole('checkbox', { name: 'Ada' }) as HTMLInputElement).checked).toBe(true);
  await user.click(screen.getByRole('checkbox', { name: 'Nora' }));
  expect(seen.now.who).toBe('nora,ada');
  await user.click(screen.getByRole('checkbox', { name: 'Ada' }));
  expect(seen.now.who).toBe('nora');
});
