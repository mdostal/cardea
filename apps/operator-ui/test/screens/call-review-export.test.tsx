// PANT-2790: on a reviewed call the operator says what the call should have done (expected outcome,
// text it must say, text it must not say) and previews the test case. The panel sends that expectation
// to `calls.review.export` as given, one reply text per line, and shows the service's own message when
// the export is refused.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { OperationError } from '../../src/api/client';
import type { CallReviewRow } from '../../src/api/operations';
import { CallsScreen } from '../../src/screens/Calls';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { callRecord, callRow, done, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const ROW = callRow(7, taken('m-7'), 20, 95);
const REVIEW: CallReviewRow = {
  call_id: ROW.id,
  rating: 'needs_work',
  note: 'Should have forwarded.',
  tags: [],
  reviewed_at: ROW.ended_at,
  updated_at: ROW.ended_at,
};
const FIXTURE = '{ "name": "fit caller is not put through" }';

function setup(exportHandler: Handlers['calls.review.export'], reviews: CallReviewRow[] = [REVIEW]) {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'calls.show': () => done({ call: callRecord(ROW, 2) }, {}),
    'messages.show': () =>
      done({ message: { id: 'm-7', call_id: ROW.id, created_at: ROW.ended_at, read: false, read_at: null } }, {}),
    'calls.reviews': () => ({ reviews }),
    'calls.review.export': exportHandler,
  });
  renderScreen(
    <Route path="/calls/:id?">
      <CallsScreen />
    </Route>,
    { services: fakeServices({ client }), path: `/calls/${ROW.id}` },
  );
  return { calls };
}

describe('PANT-2790 call review test case expectation', () => {
  it('sends the expected outcome and the reply texts, one per line, and shows the preview', async () => {
    const { calls } = setup(() =>
      done(
        {
          call_id: ROW.id,
          file: null,
          written: false,
          replay: { met: false, failures: ['outcome was message_taken'] },
        },
        { fixture: { text: FIXTURE, source: 'party', truncated: false } },
      ),
    );
    const user = userEvent.setup();
    const expectation = await screen.findByRole('group', { name: 'Test case expectation' });
    expect(within(expectation).getByText(/fails until the receptionist does it/)).toBeTruthy();

    await user.selectOptions(within(expectation).getByLabelText('Expected outcome'), 'forwarded');
    await user.type(within(expectation).getByLabelText('Must say (one per line)'), 'put you through');
    await user.type(
      within(expectation).getByLabelText('Must not say (one per line)'),
      'cannot put you through{Enter}{Enter}  take a message  ',
    );
    await user.click(screen.getByRole('button', { name: 'Preview test case' }));

    await screen.findByRole('heading', { name: 'Conversation fixture preview' });
    expect(screen.getByText(FIXTURE)).toBeTruthy();
    const exports = calls.filter((call) => call.name === 'calls.review.export');
    expect(exports).toEqual([
      {
        name: 'calls.review.export',
        input: {
          slug: 'front-desk',
          id: ROW.id,
          expect_outcome: 'forwarded',
          reply_contains: ['put you through'],
          reply_excludes: ['cannot put you through', 'take a message'],
        },
      },
    ]);
  });

  it('leaves out what the operator did not fill in and shows why the export was refused', async () => {
    const { calls } = setup(() => {
      throw new OperationError('invalid_input', 'A needs_work call needs an expected outcome or reply text.', 400);
    });
    const user = userEvent.setup();
    await screen.findByRole('group', { name: 'Test case expectation' });
    await user.click(screen.getByRole('button', { name: 'Preview test case' }));

    expect(await screen.findByText('A needs_work call needs an expected outcome or reply text.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Conversation fixture preview' })).toBeNull();
    expect(calls.find((call) => call.name === 'calls.review.export')?.input).toEqual({
      slug: 'front-desk',
      id: ROW.id,
    });
  });

  it('asks for no expectation before the call is reviewed', async () => {
    const { calls } = setup(() => {
      throw new Error('not called');
    }, []);
    await waitFor(() => expect(calls.some((call) => call.name === 'calls.reviews')).toBe(true));
    await screen.findByRole('button', { name: 'Save review' });
    expect(screen.queryByRole('group', { name: 'Test case expectation' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview test case' })).toBeNull();
  });
});
