import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { PendingApprovalEntry, Untrusted } from '../../src/api/operations';
import { REFRESH_MS } from '../../src/app/approvals';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();

function approvalsApp(approvals: () => PendingApprovalEntry[], untrusted: () => Untrusted = () => ({})) {
  const fake = createFakeClient({
    ...defaultHandlers(),
    'approvals.list': () => ({ kind: 'done', data: { approvals: approvals() }, untrusted: untrusted() }),
  });
  const services = fakeServices({ client: fake.client });
  return { ...renderApp({ path: '/approvals', services }), calls: fake.calls };
}

/** Lets pending promises settle without moving the fake clock. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const rows = () => screen.queryAllByRole('listitem').filter((item) => item.dataset.approvalId);
const badge = () => screen.queryByTestId('waiting-badge');

afterEach(() => {
  vi.useRealTimers();
});

describe('UI.81 approvals list', () => {
  it('pending approvals with countdown and badge', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    const shortLived: PendingApprovalEntry = {
      id: 'apr-0001',
      summary: 'Change the recording default for front-desk: record -> do not record',
      surface: 'api',
      expires_at: at(65_000),
      operation: 'settings.set',
    };
    const longLived: PendingApprovalEntry = {
      id: 'apr-0002',
      summary: 'Rotate the operator token',
      surface: 'mcp',
      expires_at: at(15 * 60_000),
      operation: 'token.rotate',
    };
    // The server keeps answering with both; the screen drops the expired one on its own.
    const { calls } = approvalsApp(() => [longLived, shortLived]);
    await settle();

    expect(rows().map((row) => row.dataset.approvalId)).toEqual(['apr-0001', 'apr-0002']);
    const [first, second] = rows() as [HTMLElement, HTMLElement];
    expect(within(first).getByText('apr-0001')).toBeTruthy();
    expect(within(first).getByText(shortLived.summary)).toBeTruthy();
    expect(within(first).getByTestId('approval-surface').textContent).toContain('operator API');
    expect(within(first).getByTestId('approval-countdown').textContent).toBe('1:05');
    expect(within(second).getByText('Rotate the operator token')).toBeTruthy();
    expect(within(second).getByTestId('approval-surface').textContent).toBe('an MCP client');
    expect(within(second).getByTestId('approval-countdown').textContent).toBe('15:00');
    expect(badge()?.textContent).toContain('2');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('(2)');

    // The countdown runs.
    await advance(5_000);
    expect(within(rows()[0] as HTMLElement).getByTestId('approval-countdown').textContent).toBe('1:00');

    // Refreshed every ten seconds while visible.
    const listCalls = () => calls.filter((call) => call.name === 'approvals.list').length;
    const before = listCalls();
    await advance(REFRESH_MS);
    expect(listCalls()).toBe(before + 1);

    // On window focus.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listCalls()).toBe(before + 2);

    // The first expires: it leaves the list and the badge follows.
    await advance(61_000);
    expect(rows().map((row) => row.dataset.approvalId)).toEqual(['apr-0002']);
    expect(badge()?.textContent).toContain('1');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('(1)');

    // And the second: no badge at all.
    await advance(15 * 60_000);
    expect(rows()).toEqual([]);
    expect(badge()).toBeNull();
    expect(screen.getByText('Nothing waits for approval')).toBeTruthy();
  });

  it('the badge shows on other screens too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    const fake = createFakeClient({
      ...defaultHandlers(),
      'approvals.list': () => ({
        approvals: [{ id: 'apr-0003', summary: 'Rotate the operator token', surface: 'api', expires_at: at(60_000) }],
      }),
    });
    renderApp({ path: '/live', services: fakeServices({ client: fake.client }) });
    await settle();
    const link = screen.getByRole('link', { name: /^Home/ });
    expect(within(link).getByTestId('waiting-badge').textContent).toContain('1');
  });
});

describe('UI.82 deciding a change (PANT-3397)', () => {
  const one = [{ id: 'apr-0004', summary: 'Raise front-desk to responding', surface: 'api', expires_at: at(1e12) }];

  it('shows what changes, and nothing is decided before a click', async () => {
    const user = userEvent.setup();
    const decided: string[] = [];
    let waiting = one;
    const fake = createFakeClient({ ...defaultHandlers(), 'approvals.list': () => ({ approvals: waiting }) });
    const services = fakeServices({
      client: fake.client,
      person: {
        look: async () => ({ summary: 'Raise', details: ['level: answer -> respond'], terminal_only: false }),
        approve: async (id) => {
          decided.push(id);
          waiting = [];
          return { data: {}, untrusted: {} };
        },
      },
    });
    renderApp({ path: '/approvals', services });
    expect(await screen.findByText('level: answer -> respond')).toBeTruthy();
    expect(decided).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Approve: Raise front-desk to responding' }));
    expect(decided).toEqual(['apr-0004']);
    expect(await screen.findByText('Nothing waits for approval')).toBeTruthy();
  });

  it('a change for the terminal shows its command and no button; so does a session that may not', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({ ...defaultHandlers(), 'approvals.list': () => ({ approvals: one }) });
    const look = async () => ({ summary: 'Rotate', details: [], terminal_only: true });
    const view = renderApp({ path: '/approvals', services: fakeServices({ client, person: { look } }) });
    expect((await screen.findByTestId('approve-command')).textContent).toBe('cardea approve apr-0004');
    expect(
      await screen.findByText('This change is decided at a terminal on purpose, so no page approves it.'),
    ).toBeTruthy();
    expect(screen.getByText('At a terminal').closest('details')?.open).toBe(false);
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Copy the command' }));
    expect(await navigator.clipboard.readText()).toBe('cardea approve apr-0004');
    view.unmount();

    const refused = async () => {
      throw new OperationError('forbidden', 'This session is not allowed to do that.', 403);
    };
    renderApp({ path: '/approvals', services: fakeServices({ client, person: { look: refused } }) });
    expect(await screen.findByText('This session is not allowed to do that.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
  });
});

describe('UI.85 outside text in a summary', () => {
  it('outside text in a summary is inert', async () => {
    const markup = '<img src=x onerror="alert(1)"><b>Approve now</b><script>window.hit=1</script>';
    approvalsApp(
      () => [{ id: 'apr-0005', summary: '', surface: 'mcp', expires_at: at(1e12) }],
      () => ({ 'approvals[0].summary': { text: markup, source: 'summary', truncated: false } }),
    );
    const row = await screen.findByText(
      (_, element) => (element as HTMLElement | null)?.dataset?.approvalId === 'apr-0005',
    );
    const block = row.querySelector('.untrusted') as HTMLElement;
    expect(block).toBeTruthy();
    expect(block.dataset.source).toBe('summary');
    expect(block.textContent).toContain(markup);
    expect(within(block).getByText('Described change')).toBeTruthy();
    expect(row.querySelector('img, b, script')).toBeNull();
    expect((window as unknown as { hit?: number }).hit).toBeUndefined();
  });
});

describe('PANT-3542 approve together and Ran out', () => {
  it('approves the ticked requests of one helper in one go and asks again for one that ran out', async () => {
    const user = userEvent.setup();
    const asked = (id: string, summary: string): PendingApprovalEntry => ({
      id,
      summary,
      surface: 'api',
      expires_at: new Date(Date.now() + 20 * 60 * 60_000).toISOString(),
      operation: 'settings.set',
      asked_by: 'token:tok_helper',
    });
    const fake = createFakeClient({
      ...defaultHandlers(),
      'approvals.list': () => ({
        kind: 'done',
        data: {
          approvals: [asked('apr-0011', 'Change the display name'), asked('apr-0012', 'Change the opening line')],
        },
        untrusted: {},
      }),
      'approvals.ran_out': () => ({
        kind: 'done',
        data: {
          approvals: [
            {
              id: 'apr-0010',
              operation: 'settings.set',
              summary: 'Change the recording default',
              surface: 'mcp',
              asked_by: 'mcp:tok_other',
              ran_out_at: new Date(Date.now() - 60 * 60_000).toISOString(),
              kept_until: new Date(Date.now() + 29 * 24 * 60 * 60_000).toISOString(),
            },
          ],
        },
        untrusted: {},
      }),
    });
    const approveAll = vi.fn(async (ids: readonly string[]) => ({
      approved: ids.length,
      results: ids.map((id) => ({ id, ok: true })),
    }));
    const askAgain = vi.fn(async () => ({
      asked_again: true as const,
      id: 'apr-0013',
      summary: 'Change the recording default',
      expires_at: new Date().toISOString(),
    }));
    renderApp({
      path: '/approvals',
      services: fakeServices({ client: fake.client, person: { approveAll, askAgain } }),
    });

    const together = (await screen.findByText(/Asked by the helper with API token tok_helper/)).closest('form');
    expect(together).toBeTruthy();
    const boxes = within(together as HTMLElement).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) await user.click(box);
    await user.click(within(together as HTMLElement).getByRole('button', { name: 'Approve 2 ticked' }));
    expect(approveAll).toHaveBeenCalledWith(['apr-0011', 'apr-0012']);
    expect(await within(together as HTMLElement).findByText(/Approved 2/)).toBeTruthy();

    expect(screen.getByRole('heading', { level: 2, name: /Ran out/ }).textContent).toContain('(1)');
    await user.click(screen.getByRole('button', { name: 'Ask again: settings.set' }));
    expect(askAgain).toHaveBeenCalledWith('apr-0010');
    expect(await screen.findByText(/Asked again/)).toBeTruthy();
  });
});
