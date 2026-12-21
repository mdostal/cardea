// PANT-3021: a choice that is planned and not built yet is listed after the built ones, greyed, with
// aria-disabled, never selectable, and shows the ticket that builds it. Its words are text.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { WizardFieldView } from '../../src/api/operations';
import { Field } from '../../src/wizard/Field';

const CARRIER: WizardFieldView = {
  name: 'reach.carrier',
  label: 'Carrier',
  kind: 'choice',
  required: true,
  choices: ['plivo', 'twilio'],
  default: 'plivo',
  options: [
    { value: 'plivo', label: 'Plivo', about: 'Often a lower price per minute.' },
    { value: 'twilio', label: 'Twilio' },
    {
      value: 'numbers.signalwire',
      label: 'SignalWire <b>next</b>',
      about: 'A phone company account that holds your number.',
      planned: { ticket: 'PANT-3023' },
    },
    { value: 'numbers.telnyx', label: 'Telnyx', planned: { ticket: 'PANT-3024' } },
  ],
};

it('PANT-3021 shows planned choices after the built ones, greyed and not selectable, with their ticket', async () => {
  const user = userEvent.setup();
  const picked: (string | boolean)[] = [];
  const { container } = render(<Field field={CARRIER} value="plivo" onChange={(value) => picked.push(value)} />);
  const group = screen.getByRole('group', { name: 'Carrier' });
  const radios = within(group).getAllByRole('radio');
  // Built first, planned after, in order.
  expect(radios.map((radio) => radio.closest('label')?.querySelector('.opt-text > span')?.textContent)).toEqual([
    'Plivo',
    'Twilio',
    'SignalWire <b>next</b>',
    'Telnyx',
  ]);
  const planned = radios.slice(2);
  for (const radio of planned) {
    expect(radio.getAttribute('aria-disabled')).toBe('true');
    expect((radio as HTMLInputElement).disabled).toBe(true);
    expect((radio as HTMLInputElement).checked).toBe(false);
    expect(radio.closest('label')?.getAttribute('data-planned')).toBe('true');
  }
  for (const radio of radios.slice(0, 2)) expect(radio.getAttribute('aria-disabled')).toBeNull();

  // The ticket and the word "planned" are shown; the label is text, never markup.
  expect(screen.getByText('PANT-3023')).toBeTruthy();
  expect(screen.getByText('PANT-3024')).toBeTruthy();
  expect(group.textContent).toContain('Planned, not built yet');
  expect(container.querySelector('label b')).toBeNull();

  // Clicking one does nothing; a built one still answers.
  await user.click(planned[0] as HTMLElement);
  await user.click(within(group).getByText('Telnyx'));
  expect(picked).toEqual([]);
  await user.click(within(group).getByRole('radio', { name: /Twilio/ }));
  expect(picked).toEqual(['twilio']);
});

it('PANT-3021 keeps the built labels when a field has planned options, and leaves them out of "Technical names"', () => {
  render(<Field field={CARRIER} value="plivo" onChange={() => undefined} />);
  // Built options keep their labels (the planned ones are not counted against `choices`).
  expect(screen.getByRole('radio', { name: /Plivo/ })).toBeTruthy();
  expect(screen.getByRole('radio', { name: /Twilio/ })).toBeTruthy();
  // Plivo and Twilio read as their ids, so there is nothing technical to show; a planned id is never listed.
  expect(screen.queryByText('Technical names')).toBeNull();
  expect(document.body.textContent).not.toContain('numbers.signalwire');
});
