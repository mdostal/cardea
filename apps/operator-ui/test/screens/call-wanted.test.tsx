// PANT-4179 (s36-wanted): "Did you want this call?" on the call screen. One press of Yes, No or Spam sends
// `calls.wanted`; pressing another changes it; pressing the one that is down takes it back; a mark an AI client set
// says so. Fictional records only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import type { CallWanted, WantedMark } from '../../src/api/operations';
import { CallsScreen } from '../../src/screens/Calls';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callRecord, callRow, done, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const ROW = callRow(7, taken('m-7'), 20, 95);
const AT = ROW.ended_at;

function setup(wanted: CallWanted | null) {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'calls.show': () => done({ call: { ...callRecord(ROW, 2), wanted } }, {}),
    'messages.show': () =>
      done({ message: { id: 'm-7', call_id: ROW.id, created_at: AT, read: false, read_at: null } }, {}),
    'calls.reviews': () => ({ reviews: [] }),
    'calls.wanted': ({ mark }: { mark: WantedMark | 'none' }) => ({
      call_id: ROW.id,
      wanted: mark === 'none' ? null : { mark, set_by: 'person', marked_at: AT, updated_at: AT },
      changed: true,
    }),
  });
  renderScreen(
    <Route path="/calls/:id?">
      <CallsScreen />
    </Route>,
    { services: fakeServices({ client }), path: `/calls/${ROW.id}` },
  );
  return { calls };
}

const pressed = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);

describe('PANT-4179 Did you want this call?', () => {
  it('keeps one press, changes it and takes it back', async () => {
    const { calls } = setup(null);
    const user = userEvent.setup();
    const panel = await screen.findByRole('region', { name: 'Did you want this call?' });
    expect(pressed(panel)).toEqual([]);

    await user.click(within(panel).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(pressed(panel)).toEqual(['Yes']));
    await user.click(within(panel).getByRole('button', { name: 'Spam' }));
    await waitFor(() => expect(pressed(panel)).toEqual(['Spam']));
    await user.click(within(panel).getByRole('button', { name: 'Spam' }));
    await waitFor(() => expect(pressed(panel)).toEqual([]));

    expect(calls.filter((call) => call.name === 'calls.wanted').map((call) => call.input)).toEqual([
      { slug: 'front-desk', id: ROW.id, mark: 'yes' },
      { slug: 'front-desk', id: ROW.id, mark: 'spam' },
      { slug: 'front-desk', id: ROW.id, mark: 'none' },
    ]);
  });

  it('shows the kept mark and says when an AI client set it', async () => {
    setup({ mark: 'no', set_by: 'ai_client', marked_at: AT, updated_at: AT });
    const panel = await screen.findByRole('region', { name: 'Did you want this call?' });
    expect(pressed(panel)).toEqual(['No']);
    expect(within(panel).getByText('Marked by an AI client.')).toBeTruthy();
  });
});
