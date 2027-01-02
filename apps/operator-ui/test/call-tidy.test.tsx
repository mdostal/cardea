// PANT-4926: the call page marks a conversation real, a test or spam, and archives it, and says what the service kept.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { OperationError } from '../src/api/client';
import type { CallLabel } from '../src/api/operations';
import { CallsScreen } from '../src/screens/Calls';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { callRecord, callRow, done, ENDED, NOW } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const ROW = callRow(7, ENDED, 20, 95);

function setup(fail?: string) {
  let state: { label: CallLabel | null; archived_at: string | null } = { label: null, archived_at: null };
  const answer = () =>
    done({ call_id: ROW.id, ...state, archived: state.archived_at !== null, changed: true }, {});
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'calls.show': () => done({ call: callRecord(ROW, 2) }, {}),
    'calls.label': (input: { label: CallLabel | 'none' }) => {
      if (fail) throw new OperationError('invalid_input', fail, 400);
      state = { ...state, label: input.label === 'none' ? null : input.label };
      return answer();
    },
    'calls.archive': (input: { undo: boolean }) => {
      state = { ...state, archived_at: input.undo ? null : NOW.toISOString() };
      return answer();
    },
  } as never);
  renderScreen(
    <Route path="/calls/:id?">
      <CallsScreen />
    </Route>,
    { services: fakeServices({ client }), path: '/calls/c-0007' },
  );
  return calls;
}

const panel = () => screen.findByRole('region', { name: 'Mark and archive' });

describe('PANT-4926 mark and archive on the call page', () => {
  it('marks, clears the mark by pressing it again, and archives and puts back', async () => {
    const calls = setup();
    const user = userEvent.setup();
    const tidy = within(await panel());
    const spam = tidy.getByRole('button', { name: 'Spam' });
    expect(spam.getAttribute('aria-pressed')).toBe('false');

    await user.click(spam);
    await waitFor(() => expect(tidy.getByRole('button', { name: 'Spam' }).getAttribute('aria-pressed')).toBe('true'));
    expect(calls.find((c) => c.name === 'calls.label')?.input).toEqual({
      slug: expect.any(String),
      id: 'c-0007',
      label: 'spam',
    });
    await user.click(tidy.getByRole('button', { name: 'Spam' }));
    await waitFor(() => expect(tidy.getByRole('button', { name: 'Spam' }).getAttribute('aria-pressed')).toBe('false'));
    expect(calls.filter((c) => c.name === 'calls.label').at(-1)?.input).toMatchObject({ label: 'none' });

    await user.click(tidy.getByRole('button', { name: 'Archive' }));
    expect(await tidy.findByText(/listed only under Archived; nothing was deleted/)).toBeTruthy();
    await user.click(tidy.getByRole('button', { name: 'Put back in Conversations' }));
    await waitFor(() => expect(tidy.getByRole('button', { name: 'Archive' })).toBeTruthy());
    expect(calls.filter((c) => c.name === 'calls.archive').map((c) => (c.input as { undo: boolean }).undo)).toEqual([
      false,
      true,
    ]);
  });

  it('says why when the service refuses', async () => {
    setup('No such call for this receptionist.');
    const tidy = within(await panel());
    await userEvent.setup().click(tidy.getByRole('button', { name: 'Test' }));
    expect((await tidy.findByRole('alert')).textContent).toBe('No such call for this receptionist.');
    expect(tidy.getByRole('button', { name: 'Test' }).getAttribute('aria-pressed')).toBe('false');
  });
});
