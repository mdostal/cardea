// PANT-3162 (walkthrough #21): the booking step's time zone box shows the detected zone the review will
// use, so the operator sees it before Next. The screen has no rule of its own: the fake plan suggests it.
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { WizardNext, WizardStepView } from '../../src/api/operations';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const BOOKING: WizardStepView = {
  id: 'booking_event',
  title: 'Offer appointments for approval',
  fields: [
    {
      name: 'booking.time_zone',
      label: 'Time zone (for example Europe/Paris)',
      kind: 'text',
      required: true,
      suggested: 'America/Chicago',
    },
  ],
};

const plan = (): WizardNext => ({
  steps: [{ id: BOOKING.id, title: BOOKING.title }],
  next: BOOKING,
  progress: { index: 0, total: 1 },
  protected_values: [],
  unavailable: [],
  problems: [],
  review: [],
});

it('PANT-3162 the time zone box starts on the detected zone', async () => {
  const { client } = createFakeClient({ 'wizard.next': plan });
  renderScreen(<Wizard />, { services: fakeServices({ client }) });
  const box = (await screen.findByRole('textbox', {
    name: 'Time zone (for example Europe/Paris)',
  })) as HTMLInputElement;
  expect(box.value).toBe('America/Chicago');
});
