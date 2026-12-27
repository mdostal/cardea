import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { KEY_NEXT } from '../../src/wizard/SecretHandOff';
import { StepForm } from '../../src/wizard/StepForm';

const props = {
  answers: { slug: 'studio' },
  problems: [],
  onChange: vi.fn(),
  refresh: vi.fn(),
  onNext: vi.fn(),
  protectedValues: ['AUTH_ID', 'AUTH_TOKEN'].map((key) => ({
    field: `numbers.plivo.${key}`,
    present: false,
    after_apply: true,
    command: 'cardea settings wizard studio numbers',
  })),
};

it('says once on the Plivo number step that the account keys are pasted after setup', () => {
  render(
    <StepForm
      {...props}
      step={{
        id: 'numbers.plivo.number',
        title: 'Number',
        fields: [
          { name: 'numbers.plivo.AUTH_ID', label: 'Plivo Auth ID and Auth Token', kind: 'secret', required: true },
        ],
      }}
    />,
  );
  expect(screen.getByText(KEY_NEXT)).toBeTruthy();
  expect(screen.queryByText(/terminal|cardea settings/)).toBeNull();
  expect(screen.getByText(/Auth ID and Auth Token/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('unwraps terminal prose, fills the short name and marks optional fields once', () => {
  render(
    <StepForm
      {...props}
      step={{
        id: 'reach',
        title: 'Reach',
        help: 'The next\nsteps use `cardea talk <slug>`.\nPress Enter for casual.\n- One\n- Two',
        fields: [{ name: 'area', label: 'Area code (optional)', kind: 'text', required: false }],
      }}
    />,
  );
  // The line with a command is unwrapped whole, then kept closed under "At a terminal" (PANT-3649).
  expect(screen.getByText(/The next steps/).textContent).toBe('The next steps use cardea talk studio.');
  expect(screen.getByText(/The next steps/).closest('details.at-a-terminal')).toBeTruthy();
  expect(screen.getByText(/Choose casual/).textContent).toBe('Choose casual.\n- One\n- Two');
  expect(screen.getByText(/Area code/).textContent).toBe('Area code (optional)');
  expect(screen.queryByText('Plivo account')).toBeNull();
});
