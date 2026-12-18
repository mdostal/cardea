// PANT-2740: a choice shows each option by its plain label, with what it is for and its cost and
// speed; the raw ids stay behind a closed "Technical names" toggle. A label is text, never markup.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WizardFieldView } from '../../src/api/operations';
import { Field } from '../../src/wizard/Field';

const MODEL: WizardFieldView = {
  name: 'adapters.llm',
  label: 'Conversation model',
  kind: 'choice',
  required: true,
  choices: ['llm.google', 'llm.openai-compatible', 'none'],
  default: 'llm.google',
  options: [
    {
      value: 'llm.google',
      label: 'Google Gemini (recommended)',
      about: 'A model hosted by Google.',
      note: 'Cost: lowest per call of the hosted models. Speed: fast.',
    },
    { value: 'llm.openai-compatible', label: 'A model on your own computer <b>or</b> server' },
    { value: 'none', label: 'None', about: 'Leave it out.' },
  ],
};

it('PANT-2740 lists every option by its label, and keeps the ids behind "Technical names"', async () => {
  const user = userEvent.setup();
  const picked: (string | boolean)[] = [];
  const { container } = render(<Field field={MODEL} value="llm.google" onChange={(value) => picked.push(value)} />);
  const group = screen.getByRole('group', { name: 'Conversation model' });
  const radios = within(group).getAllByRole('radio');
  expect(radios.map((radio) => radio.closest('label')?.querySelector('.opt-text > span')?.textContent)).toEqual([
    'Google Gemini (recommended)',
    'A model on your own computer <b>or</b> server',
    'None',
  ]);
  // What it is for and what it costs, under the label.
  expect(screen.getByText('A model hosted by Google.')).toBeTruthy();
  expect(screen.getByText('Cost: lowest per call of the hosted models. Speed: fast.')).toBeTruthy();
  // A label is text: nothing in it becomes markup.
  expect(container.querySelector('label b')).toBeNull();

  // No id is visible until "Technical names" is opened; there, each label is followed by its id.
  const technical = screen.getByText('Technical names').closest('details') as HTMLDetailsElement;
  expect(technical.open).toBe(false);
  const shown = [...group.querySelectorAll('label')].map((label) => label.textContent).join(' ');
  expect(shown).not.toMatch(/llm\.|openai-compatible/);
  expect(technical.textContent).toContain('Google Gemini (recommended): llm.google');
  expect(technical.textContent).not.toContain('None: none');
  await user.click(screen.getByText('Technical names'));
  expect(technical.open).toBe(true);

  // Choosing by the label answers the id.
  await user.click(within(group).getByRole('radio', { name: /A model on your own computer/ }));
  expect(picked).toEqual(['llm.openai-compatible']);
});

it('a choice without words shows each value as it is, and no toggle', () => {
  const field: WizardFieldView = { name: 'tone', label: 'Tone', kind: 'choice', required: true, choices: ['plain'] };
  render(<Field field={field} value={undefined} onChange={() => undefined} />);
  expect(screen.getByRole('radio', { name: 'plain' })).toBeTruthy();
  expect(screen.queryByText('Technical names')).toBeNull();
});
