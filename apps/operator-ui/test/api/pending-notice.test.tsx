import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createOperationsClient } from '../../src/api/client';
import { createMemorySession } from '../../src/api/session';
import { withPendingNotices } from '../../src/app/approvals';
import { createFakeClient } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const approval = { id: 'apr-0042', summary: 'Raise front-desk to responding', expires_at: '2099-01-01T00:00:00Z' };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('UI.84 pending notice', () => {
  it('a 202 becomes a notice', async () => {
    // The real client answers a 202 with a pending approval, and the wrapper reports it.
    const fetch = vi.fn(async () => json(202, { data: { pending_approval: approval }, untrusted: {} }));
    const real = createOperationsClient({
      session: createMemorySession('test-token'),
      fetch: fetch as typeof globalThis.fetch,
    });
    const seen: string[] = [];
    const wrapped = withPendingNotices(real, (pending) => seen.push(pending.id));
    const result = await wrapped.call('receptionist.list', {});
    expect(result.kind).toBe('pending_approval');
    expect(seen).toEqual(['apr-0042']);

    // In the app: any operation answering 202 shows a notice with the id that links to the screen.
    const user = userEvent.setup();
    const fake = createFakeClient({
      'receptionist.list': () => ({ kind: 'pending_approval', approval, untrusted: {} }),
      'approvals.list': () => ({
        approvals: [{ id: approval.id, summary: approval.summary, surface: 'api', expires_at: approval.expires_at }],
      }),
    });
    const { location } = renderApp({ path: '/live', services: fakeServices({ client: fake.client }) });
    const notice = await screen.findByText(
      (_, element) =>
        (element as HTMLElement | null)?.dataset?.approvalId === 'apr-0042' &&
        element?.getAttribute('role') === 'status',
    );
    expect(within(notice).getByText('apr-0042')).toBeTruthy();
    expect(notice.textContent).toContain('Nothing has changed yet');
    const link = within(notice).getByRole('link', { name: 'See approvals' });
    expect(link.getAttribute('href')).toBe('/approvals');

    await user.click(link);
    expect(location.history.at(-1)).toBe('/approvals');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Approvals');
    await waitFor(() => expect(screen.getByTestId('approve-command').textContent).toBe('cardea approve apr-0042'));

    // Dismissed, it goes.
    await act(async () => {
      await user.click(within(notice).getByRole('button', { name: 'Dismiss' }));
    });
    expect(screen.queryByText('Nothing has changed yet', { exact: false })).toBeNull();
  });
});
