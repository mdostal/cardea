import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { HeldReplyRow } from '../../src/api/operations';
import { LinkedIn } from '../../src/screens/LinkedIn';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

it('displays untrusted text literally and copies without marking sent until requested', async () => {
  const user = userEvent.setup();
  const reply = { id: 'rpl_example', state: 'held' } as HeldReplyRow;
  const text = '<img src=x> Hello';
  const { client, calls } = createFakeClient({
    'linkedin.paste': () => ({
      kind: 'done',
      data: { reply },
      untrusted: {
        name: { source: 'party', text: '<b>Example</b>', truncated: false },
        'reply.draft_text': { source: 'assistant', text, truncated: false },
      },
    }),
    'linkedin.mark_sent': () => ({ reply: { ...reply, state: 'sent', sent_at: '2026-01-01T00:00:00Z' } }),
  });
  const { container } = renderScreen(<LinkedIn />, { services: fakeServices({ client }) });
  await user.type(screen.getByLabelText('Sender name'), 'Example');
  await user.type(screen.getByLabelText('Profile address'), 'linkedin.com/in/example-person');
  await user.type(screen.getByLabelText('Message'), 'Hello');
  await user.click(screen.getByRole('button', { name: 'Draft reply' }));
  expect(await screen.findByDisplayValue(text)).toBeTruthy();
  expect(container.querySelector('img,b')).toBeNull();
  await user.click(screen.getByText('Copy reply'));
  expect(await navigator.clipboard.readText()).toBe(text);
  expect(calls.some((c) => c.name === 'linkedin.mark_sent')).toBe(false);
  await user.click(screen.getByText('Mark sent'));
  expect(await screen.findByText(/Marked sent/)).toBeTruthy();
  expect(calls.at(-1)).toEqual({ name: 'linkedin.mark_sent', input: { slug: SLUG, id: reply.id } });
});
