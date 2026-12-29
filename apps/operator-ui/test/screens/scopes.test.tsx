import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { OperationError } from '../../src/api/client';
import { WITHHELD } from '../../src/records/text';
import { CallsScreen } from '../../src/screens/Calls';
import { Messages } from '../../src/screens/Messages';
import { conversations } from '../support/conversations';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callRow, ENDED, NOW, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const forbidden = () => {
  throw new OperationError('forbidden', 'This session is not allowed to do that.', 403);
};

const ROWS = [callRow(9, taken('m-9'), 15, 75), callRow(8, ENDED, 45)];

describe('UI.66 read-only device', () => {
  it('read-only device sees outcomes, not text', async () => {
    const { client, calls } = createFakeClient({
      ...defaultHandlers(),
      'calls.list': () => ({ calls: ROWS }),
      'conversations.list': conversations(ROWS, { withheld: true }),
      'calls.show': forbidden,
      'messages.list': forbidden,
      'messages.show': forbidden,
    });
    const services = fakeServices({ client });

    // The call: the fixed line instead of the transcript; the outcome and facts the list returned.
    const detail = renderScreen(
      <Route path="/calls/:id?">
        <CallsScreen now={() => NOW} />
      </Route>,
      { services, path: '/calls/c-0009' },
    );
    expect(await screen.findByText(WITHHELD)).toBeTruthy();
    expect(WITHHELD).toBe('This device may not read transcripts');
    const outcome = screen.getByRole('region', { name: 'Outcome' });
    expect(outcome.textContent).toMatch(/message/i);
    expect(detail.container.querySelector('[data-testid="technical-details"]')?.textContent).toContain(
      'carrier-speech',
    );
    expect(detail.container.querySelectorAll('.untrusted')).toHaveLength(0);
    expect(screen.queryByRole('list', { name: 'Transcript' })).toBeNull();
    // The caller's message is not asked for.
    expect(calls.some((c) => c.name === 'messages.show')).toBe(false);
    detail.unmount();

    // The list still shows outcomes.
    const list = renderScreen(
      <Route path="/calls/:id?">
        <CallsScreen now={() => NOW} />
      </Route>,
      { services, path: '/calls' },
    );
    await waitFor(() => expect(list.container.querySelectorAll('[data-call]')).toHaveLength(2));
    expect([...list.container.querySelectorAll('[data-outcome]')].map((r) => r.getAttribute('data-outcome'))).toEqual([
      'message_taken',
      'ended',
    ]);
    // No name and no number is guessed at, and a search that could tell one is not offered.
    expect(list.container.querySelector('.convo')?.textContent).toContain('Hidden for this device');
    expect(screen.queryByRole('searchbox')).toBeNull();
    list.unmount();

    // Messages: the fixed line, no text and no error.
    const inbox = renderScreen(<Messages />, { services });
    expect(await screen.findByText(WITHHELD)).toBeTruthy();
    expect(screen.queryByText('Messages unavailable')).toBeNull();
    expect(inbox.container.querySelectorAll('.untrusted')).toHaveLength(0);
  });
});
