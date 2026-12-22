// PANT-2741 in the browser: the short name for commands follows the name callers hear as it is typed,
// from the suggestion `wizard.next` makes, until the operator changes it; a clash gives the next free
// one. The screen has no rule of its own: the fake plan below makes the suggestion.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { WizardAnswers, WizardNext, WizardStepView } from '../../src/api/operations';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const WHERE_USED = 'It names this receptionist in commands and its folder on this machine.';

/** The identity step, with the short name suggested from `brand` clear of `taken`, as the plan makes it. */
function identity(answers: WizardAnswers, taken: string[]): WizardStepView {
  const brand = typeof answers.brand === 'string' ? answers.brand : '';
  const base = brand
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  let suggested = base;
  for (let n = 2; taken.includes(suggested); n += 1) suggested = `${base}-${n}`;
  return {
    id: 'identity',
    title: 'Your receptionist',
    fields: [
      { name: 'brand', label: 'Name callers hear', kind: 'text', required: true },
      {
        name: 'slug',
        label: 'Short name for commands',
        kind: 'text',
        required: true,
        help: WHERE_USED,
        suggestedFrom: 'brand',
        ...(base === '' ? {} : { suggested }),
      },
    ],
  };
}

const TYPE: WizardStepView = {
  id: 'type',
  title: 'What kind of receptionist',
  fields: [{ name: 'type', label: 'Type', kind: 'choice', required: true, choices: ['calls'], default: 'calls' }],
};

function planWith(taken: string[]) {
  return ({ answers }: { answers: WizardAnswers }): WizardNext => {
    const done = typeof answers.slug === 'string' && answers.slug !== '' && answers.brand;
    const next = done ? (answers.type ? null : TYPE) : identity(answers, taken);
    return {
      steps: [
        { id: 'identity', title: 'Your receptionist' },
        { id: 'type', title: TYPE.title },
      ],
      next,
      progress: { index: next === null ? 2 : next.id === 'type' ? 1 : 0, total: 2 },
      protected_values: [],
      unavailable: [],
      problems: [],
      review: next ? [] : [`slug: ${String(answers.slug)}`],
    };
  };
}

async function shortName(): Promise<HTMLInputElement> {
  return (await screen.findByRole('textbox', { name: 'Short name for commands' })) as HTMLInputElement;
}

describe('PANT-2741 the short name follows the name callers hear', () => {
  it('is filled in as the name is typed, says where it is used, and Next sends it', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({ 'wizard.next': planWith([]) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    expect((await shortName()).value).toBe('');
    expect(screen.getByText(WHERE_USED)).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Name callers hear' }), 'Example Tax Desk');
    await waitFor(async () => expect((await shortName()).value).toBe('example-tax-desk'));

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'What kind of receptionist' })).toBeTruthy();
    const sent = calls.filter((call) => call.name === 'wizard.next').at(-1)?.input as { answers: WizardAnswers };
    expect(sent.answers).toMatchObject({ brand: 'Example Tax Desk', slug: 'example-tax-desk' });
  });

  it('a clash with an existing receptionist gives the next free one', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({ 'wizard.next': planWith(['example-tax-desk']) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: 'Name callers hear' }), 'Example Tax Desk');
    await waitFor(async () => expect((await shortName()).value).toBe('example-tax-desk-2'));
  });

  it('once the operator changes it, the name no longer changes it', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({ 'wizard.next': planWith([]) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    const name = await screen.findByRole('textbox', { name: 'Name callers hear' });
    await user.type(name, 'Example');
    await waitFor(async () => expect((await shortName()).value).toBe('example'));

    const slug = await shortName();
    await user.clear(slug);
    await user.type(slug, 'front');
    await user.type(name, ' Tax Desk');
    // Long enough for a suggestion to have come back, had one been asked for and taken.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await shortName()).value).toBe('front');
  });

  it('Next pressed before the suggestion arrives still takes it (PANT-3163)', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({ 'wizard.next': planWith([]) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: 'Name callers hear' }), 'Example Studio');
    // Sooner than the suggestion delay: the box is still empty when Next goes.
    expect((await shortName()).value).toBe('');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'What kind of receptionist' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    const sent = calls.filter((call) => call.name === 'wizard.next').at(-1)?.input as { answers: WizardAnswers };
    expect(sent.answers).toMatchObject({ brand: 'Example Studio', slug: 'example-studio' });
  });
});
