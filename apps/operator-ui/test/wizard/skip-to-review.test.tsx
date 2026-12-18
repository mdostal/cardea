// PANT-2703 (S11.23): Ariadne measured "finish the wizard" at 13 steps from the live panel, nine of them Next or
// "Skip for now" on steps whose starting answers were already right. "Skip to review" answers them as those
// presses would and stops where the operator is needed. The plan below has the shape of the real one: the two
// answers, the type, the four choices, then steps that all have a starting answer.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { WizardAnswers, WizardNext, WizardStepView } from '../../src/api/operations';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const NAME: WizardStepView = {
  id: 'name',
  title: 'Your receptionist',
  fields: [
    { name: 'slug', label: 'Slug', kind: 'text', required: true },
    { name: 'brand', label: 'Brand', kind: 'text', required: true },
    { name: 'blurb', label: 'Blurb (optional)', kind: 'text', required: false },
  ],
};
const TYPE: WizardStepView = {
  id: 'type',
  title: 'What kind of receptionist',
  fields: [
    { name: 'type', label: 'Type', kind: 'choice', required: true, choices: ['calls', 'full'], default: 'calls' },
  ],
};
const CHOICES: WizardStepView[] = ['Phone provider', 'Where it runs', 'Integrations', 'Character'].map((title, i) => ({
  id: `choice${i}`,
  choiceIndex: i,
  title,
  skipField: `choice${i}.skip`,
  fields: [{ name: `choice${i}.skip`, label: 'Skip for now?', kind: 'boolean', required: true, default: false }],
}));
const STORAGE: WizardStepView = {
  id: 'storage',
  title: 'Where your data is kept',
  fields: [
    {
      name: 'storage',
      label: 'Storage',
      kind: 'choice',
      required: true,
      choices: ['local', 'folder'],
      default: 'local',
    },
  ],
};
const SCREENING: WizardStepView = {
  id: 'screening',
  title: 'Screening',
  fields: [{ name: 'fit', label: 'Who should be put through', kind: 'text', required: false }],
};
const KEY: WizardStepView = {
  id: 'key',
  title: 'The model key',
  fields: [{ name: 'key', label: 'Key', kind: 'secret', required: true }],
};
const RECORDING: WizardStepView = {
  id: 'recording',
  title: 'Call recording',
  help: 'Consent and retention reminder',
  fields: [{ name: 'record', label: 'Record call audio?', kind: 'boolean', required: true, suggested: true }],
};

/** `wizard.next` over the steps: the first with an unanswered field is next; an empty slug or brand is refused. */
function planOver(steps: WizardStepView[], held = () => false) {
  return ({ answers }: { answers: WizardAnswers }): WizardNext => {
    const problems: WizardNext['problems'] = [];
    for (const name of ['slug', 'brand']) {
      if (answers[name] === '') problems.push({ field: name, message: `${name}: has no answer` });
    }
    const next = problems.length
      ? NAME
      : (steps.find((step) =>
          step.fields.some((field) =>
            field.kind === 'secret'
              ? !held()
              : step.skipField
                ? answers[step.skipField] === undefined
                : answers[field.name] === undefined,
          ),
        ) ?? null);
    return {
      steps: steps.map(({ id, title, skipField }) => ({ id, title, ...(skipField ? { skipField } : {}) })),
      next,
      progress: { index: next ? steps.indexOf(next) : steps.length, total: steps.length },
      protected_values: [{ field: 'key', present: held(), after_apply: false, command: 'cardea wizard set-value key' }],
      unavailable: [],
      problems,
      review: next ? [] : [`slug: ${String(answers.slug)}`, `type: ${String(answers.type)}`],
    };
  };
}

const PLAN = [NAME, TYPE, ...CHOICES, STORAGE, SCREENING, RECORDING];

describe('PANT-2703 Skip to review', () => {
  it('stops before recording and sends only the choice confirmed on screen', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({ 'wizard.next': planOver(PLAN) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: 'Slug' }), 'front-desk');
    await user.type(screen.getByRole('textbox', { name: 'Brand' }), 'Front Desk');
    await user.click(screen.getByRole('button', { name: 'Skip to review' }));
    expect(await screen.findByText('Consent and retention reminder')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Skip to review' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create the receptionist' })).toBeNull();
    for (const call of calls.filter((entry) => entry.name === 'wizard.next'))
      expect((call.input as { answers: WizardAnswers }).answers).not.toHaveProperty('record');
    await user.click(screen.getByRole('radio', { name: 'No' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('button', { name: 'Create the receptionist' })).toBeTruthy();
    expect(screen.getByText('type: calls')).toBeTruthy();

    // Each step was sent once, with exactly what Next or "Skip for now" would have sent.
    const sent = calls
      .filter((call) => call.name === 'wizard.next')
      .slice(1)
      .map((call) => (call.input as { answers: WizardAnswers }).answers);
    expect(sent).toHaveLength(PLAN.length);
    expect(sent.at(-1)).toEqual({
      slug: 'front-desk',
      brand: 'Front Desk',
      blurb: '',
      type: 'calls',
      'choice0.skip': true,
      'choice1.skip': true,
      'choice2.skip': true,
      'choice3.skip': true,
      storage: 'local',
      fit: '',
      record: false,
    });

    // Back goes one step at a time, to the last step it passed, with its answer kept.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const recording = await screen.findByRole('group', { name: 'Record call audio?' });
    expect((within(recording).getByRole('radio', { name: 'No' }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Screening' })).toBeTruthy();
  });

  it('also stops when meeting recording follows a confirmed call recording choice', async () => {
    const user = userEvent.setup();
    const meeting: WizardStepView = {
      id: 'meeting_recording',
      title: 'Meeting recording',
      fields: [{ name: 'meeting', label: 'Record meeting audio?', kind: 'boolean', required: true, suggested: true }],
    };
    const { client, calls } = createFakeClient({ 'wizard.next': planOver([RECORDING, STORAGE, meeting]) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Skip to review' }));
    expect(await screen.findByRole('heading', { name: 'Meeting recording' })).toBeTruthy();
    const last = calls.filter((call) => call.name === 'wizard.next').at(-1);
    expect(last?.input).toEqual({ answers: { record: true, storage: 'local' } });
    expect(screen.queryByRole('button', { name: 'Skip to review' })).toBeNull();
  });

  it('stops at a step the plan refuses, with its messages beside the fields', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({ 'wizard.next': planOver(PLAN) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });
    await user.type(await screen.findByRole('textbox', { name: 'Slug' }), 'front-desk');
    await user.click(screen.getByRole('button', { name: 'Skip to review' }));
    expect((await screen.findByRole('alert')).textContent).toBe('brand: has no answer');
    expect(screen.getByRole('heading', { level: 2, name: 'Your receptionist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create the receptionist' })).toBeNull();
  });

  it('stops at a step that waits for a protected value, which only a terminal gives', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({ 'wizard.next': planOver([NAME, TYPE, ...CHOICES, KEY, RECORDING]) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });
    await user.type(await screen.findByRole('textbox', { name: 'Slug' }), 'front-desk');
    await user.type(screen.getByRole('textbox', { name: 'Brand' }), 'Front Desk');
    await user.click(screen.getByRole('button', { name: 'Skip to review' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'The model key' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Skip to review' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
