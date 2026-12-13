import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
const badge = () => screen.queryByTestId('approvals-badge');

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
    const link = screen.getByRole('link', { name: /^Approvals/ });
    expect(within(link).getByTestId('approvals-badge').textContent).toContain('1');
  });
});

describe('UI.82 terminal command only', () => {
  it('the command is shown; nothing approves here', async () => {
    const user = userEvent.setup();
    const { calls } = approvalsApp(() => [
      { id: 'apr-0004', summary: 'Raise front-desk to responding', surface: 'api', expires_at: at(1e12) },
    ]);
    const command = await screen.findByTestId('approve-command');
    expect(command.textContent).toBe('cardea approve apr-0004');
    expect(screen.getByText('To approve, at a terminal on the machine that runs Cardea:')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Copy the command' }));
    expect(await navigator.clipboard.readText()).toBe('cardea approve apr-0004');
    expect(screen.getByText('Copied')).toBeTruthy();

    // No control in the document approves or rejects.
    const controls = [
      ...screen.queryAllByRole('button'),
      ...screen.queryAllByRole('link'),
      ...screen.queryAllByRole('menuitem'),
      ...screen.queryAllByRole('checkbox'),
      ...document.querySelectorAll('input, form, select, textarea'),
    ];
    for (const control of controls) {
      const text = `${control.textContent ?? ''} ${control.getAttribute('aria-label') ?? ''} ${control.getAttribute('title') ?? ''} ${control.getAttribute('value') ?? ''}`;
      expect(text, 'control text').not.toMatch(/approve|reject|accept|deny/i);
    }
    // And the screen made no call except reading.
    expect(new Set(calls.map((call) => call.name))).toEqual(
      new Set(['approvals.list', 'messages.list', 'receptionist.list']),
    );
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
    expect(within(block).getByText('Described change, untrusted data')).toBeTruthy();
    expect(row.querySelector('img, b, script')).toBeNull();
    expect((window as unknown as { hit?: number }).hit).toBeUndefined();
  });
});
