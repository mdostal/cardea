// S13.19 (PANT-3242): the desk backlog on the Inbox page. Rows come from `desk.backlog.list`, the
// daily report from `desk.backlog.report`; the filters go to the operation as typed; "Show more"
// passes the cursor and appends; every outside value is shown as text; a device without install
// authority sees one message and no rows or counts.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { DeskBacklogRow } from '../../src/api/operations';
import { DESK_INSTALL_ONLY, DeskBacklog } from '../../src/inbox/DeskBacklog';
import { createFakeClient } from '../support/fake-client';
import { fakeServices, renderWithServices } from '../support/render';

const HOSTILE = '<img src=x onerror="alert(1)"><b>bold</b>';

const row = (id: string, over: Partial<DeskBacklogRow> = {}): DeskBacklogRow => ({
  id,
  source: 'linkedin',
  rule: 'leads',
  revision: 1,
  category: 'lead',
  receptionist: 'studio',
  outcome: null,
  status: 'delivered',
  hold_reason: null,
  waiting: false,
  failed: false,
  received_at: '2026-01-01T23:58:00.000Z',
  updated_at: '2026-01-01T23:58:00.000Z',
  timeline: [
    { seq: 1, type: 'received', actor: 'router', reason: null, at: '2026-01-01T23:58:00.000Z' },
    { seq: 2, type: 'assigned', actor: 'router', reason: 'rule leads', at: '2026-01-01T23:58:00.000Z' },
  ],
  ...over,
});

const TOTALS = {
  items: 2,
  categories: { scam: 1, lead: 1, reverse_call_check: 0, other: 0, unrouted: 0 },
  waiting: 1,
};

describe('S13.19 desk backlog in the Inbox', () => {
  it('lists rows, sends the filters, pages with the cursor and shows outside text as text', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({
      'desk.backlog.list': (input) =>
        input.cursor === undefined
          ? { items: [row('dsk_one', { hold_reason: HOSTILE })], next: 'CURSOR-1' }
          : { items: [row('dsk_two', { category: 'scam', waiting: true, status: 'screening' })], next: null },
    });
    const { container } = renderWithServices(<DeskBacklog />, fakeServices({ client }));
    await user.selectOptions(screen.getByLabelText(/Category/), 'lead');
    await user.selectOptions(screen.getByLabelText(/Waiting/), 'no');
    await user.click(screen.getByRole('button', { name: 'Show desk backlog' }));
    await screen.findByText('dsk_one');
    expect(calls.at(-1)).toEqual({ name: 'desk.backlog.list', input: { limit: 25, category: 'lead', waiting: false } });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain(HOSTILE);
    const timeline = screen.getByRole('list', { name: 'Timeline of dsk_one' });
    expect(
      within(timeline)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '2026-01-01T23:58:00.000Z · Router · received',
      '2026-01-01T23:58:00.000Z · Router · assigned · rule leads',
    ]);

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('dsk_two');
    expect(calls.at(-1)?.input).toMatchObject({ cursor: 'CURSOR-1', category: 'lead', waiting: false });
    expect([...container.querySelectorAll('[data-desk-item]')].map((li) => li.getAttribute('data-desk-item'))).toEqual([
      'dsk_one',
      'dsk_two',
    ]);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('shows the daily report with its totals and the waiting count', async () => {
    const user = userEvent.setup();
    const { client, calls } = createFakeClient({
      'desk.backlog.report': (input) => ({
        day: input.day ?? '2026-01-01',
        items: [row('dsk_one'), row('dsk_wait', { category: 'scam', waiting: true })],
        next: null,
        start: '2026-01-02T00:00:00.000Z',
        cutoff: '2026-01-03T00:00:00.000Z',
        totals: TOTALS,
      }),
    });
    const { container } = renderWithServices(<DeskBacklog />, fakeServices({ client }));
    await user.selectOptions(screen.getByLabelText(/Show/), 'report');
    const day = screen.getByLabelText(/Day/);
    await user.clear(day);
    await user.type(day, '2026-01-02');
    await user.selectOptions(screen.getByLabelText(/Waiting/), 'yes');
    await user.click(screen.getByRole('button', { name: 'Show desk backlog' }));
    await screen.findByText('dsk_wait');
    expect(calls.at(-1)).toEqual({
      name: 'desk.backlog.report',
      input: { limit: 25, waiting: true, day: '2026-01-02' },
    });
    expect(container.querySelector('[data-desk-totals]')?.textContent).toBe(
      '2026-01-02 UTC: 2 items (scam 1, lead 1, reverse-call check 0, other 0, not routed 0). Waiting on you 1.',
    );
  });

  it('a device without install authority sees why, and no rows or counts', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({
      'desk.backlog.list': () => {
        throw new OperationError('forbidden', 'forbidden', 403);
      },
    });
    const { container } = renderWithServices(<DeskBacklog />, fakeServices({ client }));
    await user.click(screen.getByRole('button', { name: 'Show desk backlog' }));
    await waitFor(() => expect(screen.getByText(DESK_INSTALL_ONLY)).toBeTruthy());
    expect(DESK_INSTALL_ONLY).toContain('every receptionist');
    expect(DESK_INSTALL_ONLY).not.toMatch(/--whole-install/);
    expect(container.querySelector('[data-desk-item]')).toBeNull();
    expect(container.querySelector('[data-desk-totals]')).toBeNull();
  });
});
