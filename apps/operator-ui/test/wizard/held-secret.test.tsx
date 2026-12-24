// PANT-3072 (D41): a new receptionist's calendar link is the one protected value the browser takes. It
// is a password box marked as kept secret until approved; the link goes only into the one
// `receptionist.add` call, never into `wizard.next`, and the review names it without showing it.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FINISHED_TITLE } from '../../src/wizard/Finished';
import { HELD_CARD_TITLE, HELD_NOTE, heldWhat } from '../../src/wizard/HeldSecret';
import { Wizard } from '../../src/wizard/Wizard';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { clientOver, fakePlan, ok } from '../support/wizard';

// A placeholder link: no real calendar.
const LINK = 'https://calendar.example.test/private/feed.ics';

/** The fixture plan, with its protected value a calendar link the browser may hand over. */
function heldPlan() {
  const plan = fakePlan(() => true);
  return (body: Record<string, unknown>) => {
    const next = plan(body as { answers: Record<string, string | boolean> });
    return {
      ...next,
      protected_values: next.protected_values.map((value) => ({
        ...value,
        present: false,
        after_apply: true,
        held_for_approval: true as const,
      })),
    };
  };
}

describe('a calendar link chosen in the browser', () => {
  it('is typed in a box kept secret until approved and sent only with the setup', async () => {
    const user = userEvent.setup();
    const plan = heldPlan();
    const { client, seen } = clientOver({
      'wizard.next': (body) => ok(plan(body)),
      'receptionist.add': () =>
        ok({
          slug: 'front-desk',
          recovered: false,
          calendar_approval: 'ap-0000000000003',
          calendar_notes: ['calendar waits for your approval at the terminal: cardea approve ap-0000000000003'],
          next: 'cardea receptionist list',
        }),
    });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'front-desk');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const box = await screen.findByRole('region', { name: 'Access value' });
    expect(box.textContent?.toLowerCase()).toContain(HELD_NOTE.toLowerCase());
    const input = box.querySelector('input') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('off');
    // PANT-3165: the box has the form's input style, and the note says what the value is.
    expect(input.className).toBe('field');
    expect(box.textContent).toContain('the value is not shown anywhere');
    await user.type(input, LINK);

    await user.click(screen.getByRole('button', { name: 'Next' }));
    const changes = within(await screen.findByRole('region', { name: 'Changes' })).getAllByRole('listitem');
    expect(changes.map((item) => item.textContent)).toContain('Access value: kept secret until approved');
    expect(document.body.textContent).not.toContain(LINK);

    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('A change that waits')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(document.body.textContent).not.toContain(LINK);

    // The link went once, in the setup itself; no plan request carried it.
    const added = seen.filter((request) => request.name === 'receptionist.add');
    expect(added).toHaveLength(1);
    expect(added[0]?.body).toMatchObject({ slug: 'front-desk', access: LINK });
    for (const request of seen.filter((r) => r.name === 'wizard.next'))
      expect(JSON.stringify(request.body)).not.toContain(LINK);
  });

  it('left empty, is not sent at all', async () => {
    const user = userEvent.setup();
    const plan = heldPlan();
    const { client, seen } = clientOver({
      'wizard.next': (body) => ok(plan(body)),
      // As the real operation answers (apps/receptionist/test/wizard/calendar-browser.test.ts): created,
      // no approval, and the calendar set up at the terminal.
      'receptionist.add': () =>
        ok({
          slug: 'front-desk',
          recovered: false,
          calendar_notes: [
            'calendar: not set up. Set it up at the terminal: cardea settings wizard front-desk calendar',
          ],
          next: 'cardea receptionist list',
        }),
    });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'front-desk');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const box = await screen.findByRole('region', { name: 'Access value' });
    expect(within(box).getByText(/is set up later/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('heading', { name: FINISHED_TITLE })).toBeTruthy();
    expect(
      screen.getByText('calendar: not set up. Set it up at the terminal: cardea settings wizard front-desk calendar'),
    ).toBeTruthy();
    const added = seen.find((request) => request.name === 'receptionist.add');
    expect(Object.keys(added?.body ?? {})).not.toContain('access');
  });
});

describe('the held note', () => {
  it('names what the field holds (PANT-3165)', () => {
    expect(heldWhat({ name: 'calendar.calcom.API_KEY', label: 'Cal.com API key' })).toBe('the key');
    expect(heldWhat({ name: 'calendar.ics-feed.FEED_URL', label: 'ICS feed URL' })).toBe('the link');
    expect(heldWhat({ name: 'calendar.caldav.PASSWORD', label: 'App password' })).toBe('the password');
    expect(heldWhat({ name: 'calendar.calendly.PERSONAL_ACCESS_TOKEN', label: 'Calendly token' })).toBe('the token');
  });
});
