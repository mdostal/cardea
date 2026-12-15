import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

it('S6.50 shows why a thread was skipped and treats its reference as text', async () => {
  const text = '<img src=x onerror=alert(1)>';
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'replies.list': () => ({
      kind: 'done',
      data: {
        replies: [],
        skipped: [{ channel: 'channel.gmail', reason: 'campaign', checked_at: '2026-01-01T00:00:00Z' }],
      },
      untrusted: { 'skipped[0].thread': { text, source: 'party', truncated: false } },
    }),
  });
  renderApp({ path: '/replies', services: fakeServices({ client }) });
  expect(await screen.findByText('This person is in an outreach campaign.')).toBeTruthy();
  expect(screen.getByText(text).querySelector('img')).toBeNull();
});
