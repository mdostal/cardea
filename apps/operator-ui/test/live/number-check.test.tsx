// PANT-3622: the live view and the call card say what the phone network said of the caller's number, in
// one of three fixed lines; an unknown value shows nothing.
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import type { StreamEvent } from '../../src/api/events';
import { LiveHeader } from '../../src/live/LiveHeader';
import { reduceEvents } from '../../src/live/reduce';
import { CallsScreen } from '../../src/screens/Calls';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callRecord, callRow, done, FORWARDED } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const base = {
  scopeId: 'desk',
  sessionId: 's-check-1',
  at: '2026-12-26T10:00:00.000Z',
  channel: { id: 'channel.phone-plivo', kind: 'live' },
  untrusted: {},
};
const started = (data: Record<string, unknown>): StreamEvent => ({
  ...base,
  seq: 1,
  type: 'session.started',
  data: { contactId: 'c1', mode: 'screen', controls: [], assurance: 'claimed', ...data },
});
const LINES = {
  verified: 'Number verified by the phone network',
  not_verified: 'Number not verified: it could be spoofed',
  unchecked: 'Could not be checked',
} as const;

describe('Live view: the number check (PANT-3622)', () => {
  for (const [check, line] of Object.entries(LINES)) {
    it(`shows "${line}" for ${check}`, () => {
      const view = reduceEvents([started({ numberCheck: check })]).sessions[0];
      if (!view) throw new Error('expected a session view');
      render(<LiveHeader view={view} now={() => Date.parse(base.at)} />);
      expect(screen.getByText(line)).toBeTruthy();
    });
  }

  it('shows nothing for a session without a check or with a value it does not know', () => {
    for (const data of [{}, { numberCheck: 'Verified' }]) {
      const view = reduceEvents([started(data)]).sessions[0];
      if (!view) throw new Error('expected a session view');
      expect(view.session.numberCheck).toBeUndefined();
      const { unmount } = render(<LiveHeader view={view} now={() => Date.parse(base.at)} />);
      for (const line of Object.values(LINES)) expect(screen.queryByText(line)).toBeNull();
      unmount();
    }
  });
});

describe('Call card: the number check (PANT-3622)', () => {
  it('names the check of the stored call', async () => {
    const row = { ...callRow(8, FORWARDED, 20), number_check: 'not_verified' as const };
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'calls.show': () => done({ call: callRecord(row, 1) }),
    });
    renderScreen(
      <Route path="/calls/:id?">
        <CallsScreen />
      </Route>,
      { services: fakeServices({ client }), path: `/calls/${row.id}` },
    );
    await waitFor(() => expect(screen.getByText(LINES.not_verified)).toBeTruthy());
  });
});
