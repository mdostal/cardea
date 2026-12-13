import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { fakePlan, MINUTES_CHECK } from '../support/wizard';

describe('UI.76 step form', () => {
  it('fields by kind, check message, when filter', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({ 'wizard.next': fakePlan() });
    const { container } = renderScreen(<Wizard />, { services: fakeServices({ client }) });

    // The first step, drawn from `wizard.next` alone.
    expect(await screen.findByRole('heading', { level: 2, name: 'The receptionist' })).toBeTruthy();
    expect(calls[0]).toEqual({ name: 'wizard.next', input: { answers: {} } });

    // Every kind has its input and a label.
    const slug = screen.getByRole('textbox', { name: /Short name/ });
    expect(slug.getAttribute('type')).toBe('text');
    const minutes = screen.getByRole('spinbutton', { name: /Longest call in minutes/ }) as HTMLInputElement;
    expect(minutes.value).toBe('10'); // the suggestion
    const tone = screen.getByRole('group', { name: 'Tone' });
    expect(
      within(tone)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['plain', 'warm']);
    expect((within(tone).getByRole('radio', { name: 'plain' }) as HTMLInputElement).checked).toBe(true);
    const extras = screen.getByRole('group', { name: 'Ask the extra questions?' });
    expect((within(extras).getByRole('radio', { name: 'No' }) as HTMLInputElement).checked).toBe(true);
    expect(within(extras).getByRole('radio', { name: 'Yes' })).toBeTruthy();
    // A silent field is not shown.
    expect(screen.queryByText('Region')).toBeNull();
    expect(container.querySelectorAll('[data-kind="choice"], [data-kind="boolean"]')).toHaveLength(2);
    // Progress: dots for the plan's steps, the first one current.
    const dots = within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem');
    expect(dots).toHaveLength(3);
    expect(dots[0]?.getAttribute('aria-current')).toBe('step');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();

    // A failing check: the message shows beside its field and the step stays.
    await user.type(slug, 'front-desk');
    await user.clear(minutes);
    await user.type(minutes, '99');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const problem = await screen.findByRole('alert');
    expect(problem.textContent).toBe(MINUTES_CHECK);
    expect(problem.closest('.wizard-field')?.contains(minutes)).toBe(true);
    expect(calls.at(-1)?.input).toEqual({
      answers: { slug: 'front-desk', tone: 'plain', extras: false, minutes: '99', region: 'any' },
    });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('The receptionist');

    // Fixed: with "No" for the extras the filtered step is skipped.
    await user.clear(minutes);
    await user.type(minutes, '12');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Connect the service' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Extra questions')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem')).toHaveLength(3);

    // Back, then "Yes": now the filtered step is asked.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Ask the extra questions?' })).getByRole('radio', {
        name: 'Yes',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Extra questions' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /Motto/ })).toBeTruthy();
    await waitFor(() =>
      expect(within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem')).toHaveLength(4),
    );
  });
});
