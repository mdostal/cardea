import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { WizardStepView } from '../../src/api/operations';
import { pageHelp, StepForm } from '../../src/wizard/StepForm';

// PANT-3649: a step's help never sends a person to a terminal in the open. A line with a command, or one
// that says a change is made at a terminal, is kept closed under "At a terminal"; the rest reads as before.
describe('step help on the page (PANT-3649)', () => {
  it('splits command and terminal lines from the lines a person reads', () => {
    const help = [
      'It can answer from facts you made public.',
      'Only you can turn it on, at the terminal. In a browser, leave it off for now.',
      'To turn it on later: cardea settings rules set <short name> answers',
      'Typing at the terminal: written transcript only.',
      'Several assistants can share one role: `cardea roles assign <role> --pick mix`.',
    ].join('\n');
    expect(pageHelp(help)).toEqual({
      page: 'It can answer from facts you made public.\nTyping at the terminal: written transcript only.',
      terminal: [
        'Only you can turn it on, at the terminal. In a browser, leave it off for now.',
        'To turn it on later: cardea settings rules set <short name> answers',
        'Several assistants can share one role: `cardea roles assign <role> --pick mix`.',
      ],
    });
    expect(pageHelp('No commands here.')).toEqual({ page: 'No commands here.', terminal: [] });
  });

  it('shows the commands closed under At a terminal', () => {
    const step = {
      id: 'where.provider',
      title: 'Rent a server for me',
      help: 'You see the monthly price first.\nContinue with cardea host quote --provider host.vultr at the terminal.',
      fields: [],
    } as unknown as WizardStepView;
    const { container } = render(
      <StepForm
        step={step}
        answers={{}}
        onChange={() => {}}
        problems={[]}
        protectedValues={[]}
        refresh={() => {}}
        onNext={() => {}}
      />,
    );
    const open = container.querySelector('p.step-help');
    expect(open?.textContent).toBe('You see the monthly price first.');
    const closed = container.querySelector('details.at-a-terminal');
    expect(closed?.hasAttribute('open')).toBe(false);
    expect(closed?.querySelector('summary')?.textContent).toBe('At a terminal');
    expect(closed?.textContent).toContain('cardea host quote --provider host.vultr');
  });
});
